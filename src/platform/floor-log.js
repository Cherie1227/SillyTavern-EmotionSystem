import { reviewStatus } from '../domain/personality/initial-review.js';
import { relationshipInitials } from '../panel/relationship-initial.js';

// User-initiated local export. No settings object, host headers, raw archive,
// inactive replies or other players' request caches are serialized.
const sensitive = /^(?:api[-_]?(?:key|url)|authorization|proxy-authorization|cookie|credentials|password|token|access[-_]?token|refresh[-_]?token|client[-_]?secret|custom_include_headers|headers|baseURL)$/iu;
const json = value => JSON.stringify(value, null, 2);
const unavailable = '未保存，无法回溯';
const stages = { 'bootstrap-history':'建档历史回看', detail:'正式判定', scout:'判定侦察',
    'baseline-repair':'关系建档补判', 'personality-audit':'人格建档补核', 'personality-fact-review':'人格历史复核' };

function sanitize(data, config) {
    const secrets = new Set();
    for (const key of [config.apiKey,...(config.modelProfiles ?? []).map(p=>p?.apiKey)]) {
        if (typeof key !== 'string' || !key.trim()) continue;
        secrets.add(key.trim());
        secrets.add(JSON.stringify(key.trim()).slice(1,-1));
    }
    return JSON.parse(JSON.stringify(data, (key,value) => {
        if (sensitive.test(key)) return undefined;
        if (typeof value !== 'string') return value;
        for (const secret of secrets) value = value.replaceAll(secret,'[已隐藏]');
        return value.replace(/https?:\/\/[^\s<>"'\\]+/giu,'[网址已隐藏]')
            .replace(/\bBearer\s+[^\s"'\\,}]+/giu,'Bearer [已隐藏]')
            .replace(/\bsk-[a-z0-9_-]{8,}/giu,'[已隐藏]')
            .replace(/(["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|authorization)["']?\s*[:=]\s*["']?)[^"'\s,}\\]+/giu,'$1[已隐藏]');
    }));
}

function textLog(data) {
    const lines = ['心迹 · 楼层测试日志  '+data.extensionVersion, data.exportedAt,
        '存档版本 '+data.revision+' · 共 '+data.floors.length+' 楼',data.notice, json(data.settings)];
    for (const row of data.floors) {
        const { message, settlements, inputInjection, nextInjection, requests } = row;
        lines.push('', '===== 第 '+message.index+' 楼 · '+message.name+' · 回复版本 '+message.swipeId+' =====',
            message.text, '本楼生成时的注入', inputInjection?.xml ?? unavailable,
            '本楼结算'+(row.recordId?' · '+row.recordId:''), settlements.length ? json(settlements) : '没有当前版本的结算记录',
            '本楼结算后生成的注入', nextInjection?.xml ?? unavailable);
        if (!requests.length) lines.push('本页没有可对应的判定请求');
        for (const req of requests) {
            const { output, input, ...entry } = req;
            lines.push('判定 '+entry.runId+' · '+(stages[entry.stage] ?? entry.stage),json(entry));
            if (input) lines.push('判定输入', json(input));
            if (!output) { lines.push('未记录回包'); continue; }
            const {text,...receipt} = output;
            if (Number.isInteger(receipt.nominated)) lines.push('截至本步人格提名 '+receipt.nominated+' 维，保留 '+receipt.admitted+' 维');
            if (Number.isInteger(receipt.expected)) lines.push('关系补判采纳 '+receipt.recovered+' / '+receipt.expected+' 项');
            lines.push('回执', json(receipt), '模型回包', text || '无可用正文');
        }
    }
    lines.push('', '===== 导出时的当前注入预览 =====',data.currentInjection.text ?? unavailable,
        '===== 当前读数与来源 =====', json(data.currentState));
    return lines.join('\n');
}

function currentReadings(state) {
    return Object.entries(state?.characters ?? {}).map(([characterId,actor])=>{
        const relation = actor.relationship;
        const facets = Object.entries(actor.personality?.facets ?? {}).map(([code,f])=>({
            code, baseline:f.baseline, current:f.current, level:f.level, precision:f.precision,
            baselineSource:f.baselineSource, hasEvidence:Boolean(f.anchorEvidence?.quote),
            direction:f.direction, range:f.range, referenceOnly:f.referenceOnly, reviewState:f.reviewState,
            review:reviewStatus(f,[...(actor.personality.relationshipProfiles??[]),...(actor.personality.conditionalEvidence??[])]
                .some(r=>r.code===code && r.quote && !r.readingReview?.length)),
            initialEvidence:f.anchorEvidence, conflicts:f.readingReview,
            pendingCount:f.pendingEvidence?.length,
        }));
        return { characterId, personality:facets,
            relationship:relation && { stage:relation.stage, position:relation.position,
                initial:relationshipInitials(actor,characterId,state.currentUserId,relation),
                fields:relation.fields, unobservedFields:relation.unobservedFields },
            emotion:Object.fromEntries(Object.entries(actor.emotion?.roots ?? {}).map(([id,root])=>[id,root.value])),
            desire:actor.desire?.desires?.map(({id,drive,urgency,frustration})=>({id,drive,urgency,frustration})),
            realtime:actor.realtime };
    });
}

export async function exportFloorLog({ view, owner, isCurrent, requestInputs, preview, config, version,
    recentCount, format, includeInputs = false, exportedAt = new Date().toISOString() }) {
    if (![5,10,20].includes(recentCount) || !['txt','json'].includes(format) || typeof includeInputs !== 'boolean') {
        throw new Error('导出范围或格式无效。');
    }
    const floors = await view.logFloors(recentCount);
    for (const floor of floors) for (const row of floor.settlements) {
        const people = row.sections?.personality?.characters ?? [];
        if (!people.length) continue;
        // Retain the stage of a rejection even if the next stage repairs it.
        row.personalityReview = people.map(({characterId, anchors, factReview: review}) => ({
            characterId, retained:[...new Set((anchors??[]).map(a=>a.code))],
            main:review?.pending?.map(({index,code,issue})=>({index,code,issue})),
            supplement:review?.auditPending?.map(({index,code,issue})=>({index,code,issue})),
            ...(!review && {note:'该记录未保存逐条审核信息'}),
        }));
    }
    if (!isCurrent()) throw new Error('archive-stale');
    if (!floors.length) throw new Error('当前聊天没有可导出的正文。');
    for (const floor of floors) floor.requests = requestInputs.forFloor(owner, floor, includeInputs);
    let text = null;
    try { text = preview(view) ?? null; } catch { /* A missing preview must not prevent exporting the saved data. */ }
    const data = sanitize({
        logFormatVersion:3, extensionVersion:version || '未知', exportedAt, revision:view.revision,
        notice:'含聊天正文、判定和注入，分享前请脱敏。楼号沿用请求记录的原始索引。仅附本页面仍保留且匹配当前回复的请求，缺失不代表没发过。空缺的历史注入无法回溯。',
        settings:{ enabled:config.enabled, apiMode:config.apiMode, model:config.model, stream:config.stream,
            injectEnabled:config.injectEnabled, injectionDepth:config.injectionDepth },
        floors, currentInjection:{ text }, currentState:currentReadings(view.state),
    }, config);
    const plain = format === 'txt';
    return { count:floors.length, requests:floors.reduce((sum,row)=>sum+row.requests.length,0),
        filename:'emotion-test-log-'+exportedAt.replace(/[:.]/gu,'-')+'-'+floors.length+'.'+format,
        mimeType:(plain?'text/plain':'application/json')+';charset=utf-8',
        content:plain ? textLog(data) : json(data) };
}
