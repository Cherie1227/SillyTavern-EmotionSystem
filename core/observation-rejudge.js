import { clone } from './state.js';
import { createTurnId } from './prompt.js';
import { buildJudgeInput, SAVED_READABLE_HISTORY_MODE } from './judge-input.js';
import { runPersonalityAnalysis } from './personality-workflow.js';
import { runRelationshipAnalysis } from './relationship-workflow.js';

// Stage only the observations selected by the caller. All requests, including
// an indispensable first baseline, must succeed before any live state is saved.
export async function rejudgeObservationModules(state, {turnId,messageIndex,modules,current,host}) {
    const selected = new Set(modules);
    if (!selected.has('personality') && !selected.has('relationship')) return state;
    const playerKey = host.getPlayer().key;
    const isCurrent = () => {
        const message = host.chat()[messageIndex];
        return current() && host.getPlayer().key === playerKey && message && !message.is_user && !message.is_system
            && createTurnId(messageIndex,message) === turnId;
    };
    if (!isCurrent()) throw new Error('当前聊天、人设或正文已改变，请重新选择。');
    const snapshot = state.snapshots?.find(s => s.turnId === turnId);
    if (!snapshot?.characters) throw new Error('未保存本楼开始前的角色快照，无法安全替换人格或关系观察。');
    const journal = state.affectHistory?.rows?.find(row => row.turnId === turnId);
    const timeline = (state.personalityTimeline || []).filter(row => row.turnId === turnId);
    const owners = new Set([journal?.playerKey,...timeline.map(row => row.playerKey)].filter(Boolean));
    if (owners.size !== 1 || !owners.has(playerKey)) throw new Error('无法确认本楼属于当前人设，未重析人格或关系。');
    const actors = new Set(), related = new Set();
    for (const row of timeline) {
        if (selected.has('personality')) for (const id of row.characterIds || []) actors.add(id);
        if (selected.has('relationship')) for (const id of row.relationshipCharacterIds || row.characterIds || []) related.add(id);
    }
    if (!actors.size && !related.size) throw new Error('该楼没有所选人格或关系模块的受评角色。');
    const draft = clone(state);
    const frame = state.affectHistory?.frames?.[journal?.frameKey];
    const local = { ...host, getState:() => draft, save:async () => {},
        input:index => frame ? buildJudgeInput({chat:host.chat(),targetMessageIndex:index,
            historyLength: frame.historyLength, historyMode: frame.historyMode ?? SAVED_READABLE_HISTORY_MODE,
            preprocessRules: frame.preprocessRules, preprocessingVersion: frame.preprocessingVersion ?? 'v1',
            excludeVariableUpdates: frame.excludeVariableUpdates, ...host.preprocessOptions?.(frame) }) : host.input(index),
        getEntry:id => {
            const live = host.getEntry(id) || draft.characters[id];
            if (!live || live.trackingEnabled === false) return live;
            const floor = host.relationshipSourcesForTurn?.(turnId,messageIndex,id);
            // A recorded card takes precedence over a subsequent live card edit.
            // Lore activation is delivered separately for this exact floor.
            const fields = floor?.pre?.profileFields ?? floor?.profileFields;
            if (!fields) return live;
            const cardFields = Object.fromEntries(Object.entries(fields).filter(([key]) => !key.startsWith('world:')));
            return { ...live, profileFields:cardFields };
        },
    };
    const run = async (ids, workflow) => {
        for (const id of ids) {
            if (!isCurrent()) throw new Error('当前聊天、人设或正文已改变，已放弃本次重析。');
            const result = await workflow(id,local,isCurrent,{observationTurnId:turnId});
            if (!isCurrent() || !result.observed) throw new Error('未能重新判定所选角色的本楼观察，原记录已保留。');
        }
    };
    await run(actors,runPersonalityAnalysis);
    await run(related,runRelationshipAnalysis);
    return draft;
}
