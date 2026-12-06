import test from 'node:test';
import assert from 'node:assert/strict';
import { filterJudgeText, normalizePreprocessRules, validatePreprocessRules } from '../src/input/filter.js';

const defaults = [
    { id: 'extract-content', mode: 'extract', pattern: '/<content>(.*?)<\\/content>/gs', enabled: true },
    { id: 'exclude-secrets', mode: 'exclude', pattern: '/<secrets>.*?<\\/secrets>/gs', enabled: true },
];

test('宿主清空变量与按键或下标写入的宏也整体剥离（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const raw = '这里保留。{{flushvar::score}}{{flushglobalvar::score}}{{setvarkey::score::X::Y}}'
        + '{{setglobalvarindex::score::0::1}}后续也保留。';
    const result = filterJudgeText(raw, {
        expandReadMacro: () => assert.fail('正文里的写操作不能交给宿主'),
    });
    assert.equal(result.text, '这里保留。后续也保留。');
});

test('先提取正文再排除内部秘密，并移除 HTML 自检注释与标签（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const result = filterJudgeText(`
        <pocket_status>秘密状态</pocket_status>
        <content><!-- 自检：模型说明 --><p>第一段正文。</p><secrets>隐藏秘密</secrets><p>第二段正文。</p></content>
        <摘要>重复摘要</摘要><details>额外状态</details>`, { preprocessRules: defaults });
    assert.equal(result.text, '第一段正文。\n第二段正文。');
    assert.equal(result.report.rules[0].matched, true);
    assert.equal(result.report.rules[1].matched, true);
    assert.equal(result.report.fallback, false);
    assert.doesNotMatch(result.text, /自检|秘密|摘要|状态/);
});

test('多个提取匹配使用第一捕获组并按原顺序连接（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const result = filterJudgeText('外<content>A</content>中<content>B</content>外', { preprocessRules: defaults });
    assert.equal(result.text, 'A\n\nB');
});

test('无捕获组的提取规则使用完整匹配（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const result = filterJudgeText('开头正文一结尾', {
        preprocessRules: [{ mode: 'extract', pattern: '正文.', enabled: true }],
    });
    assert.equal(result.text, '正文一');
});

test('提取未命中时保留后续排除后的原文并明确报告回退（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const result = filterJudgeText('<other>旧楼正文</other><secrets>不应读取</secrets>', {
        preprocessRules: defaults,
    });
    assert.equal(result.text, '旧楼正文');
    assert.equal(result.report.fallback, true);
    assert.equal(result.report.extractMatched, false);
    assert.equal(result.report.enabledExtractCount, 1);
});

test('规则严格按顺序执行，后面的提取只处理前面的结果（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const result = filterJudgeText('<content>保留<drop>删除</drop></content><content>第二段</content>', {
        preprocessRules: [
            ...defaults,
            { id: 'second-extract', mode: 'extract', pattern: '保留|第二段', enabled: true },
        ],
    });
    assert.equal(result.text, '保留\n\n第二段');
});

test('禁用规则不执行，也不要求其空白正则有效（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const result = filterJudgeText('公开<secrets>保留</secrets>', {
        preprocessRules: [
            { ...defaults[0], enabled: false },
            { ...defaults[1], enabled: false },
            { id: 'draft', mode: 'exclude', pattern: '', enabled: false },
        ],
    });
    assert.equal(result.text, '公开 保留');
    assert.equal(result.report.rules[0].matched, false);
});

test('脚本、样式和注释始终移除，支持中文标签、裸正则及实体（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const result = filterJudgeText('<正文>甲&lt;乙&nbsp;丙<!-- 自检 --><style>.x{}</style><script>bad()</script></正文>', {
        preprocessRules: [{ mode: 'extract', pattern: '<正文>(.*?)</正文>', enabled: true }],
    });
    assert.equal(result.text, '甲<乙 丙');
});

test('无效正则给出规则位置，不允许静默发送未过滤全文（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    assert.throws(
        () => filterJudgeText('完整秘密正文', { preprocessRules: [{ id: 'bad', mode: 'exclude', pattern: '/[/gs', enabled: true }] }),
        /第 1 条规则（bad）正则无效/,
    );
    assert.throws(() => validatePreprocessRules([{ id: 'blank', pattern: '', enabled: true }]), /还没有填写正则/);
});

test('标签名模式直接提取带属性正文，并按名称排除多个状态标签（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const result = filterJudgeText('<content class="story">第一段<secrets>秘密</secrets></content><正文>第二段</正文><pocket_status>状态</pocket_status>', {
        preprocessRules: [
            { id: 'tags', mode: 'extract', format: 'tag', pattern: 'content，正文', enabled: true },
            { id: 'hidden', mode: 'exclude', format: 'tag', pattern: 'secrets、pocket_status', enabled: true },
        ],
    });
    assert.equal(result.text, '第一段\n\n第二段');
    assert.equal(result.report.fallback, false);
    assert.equal(result.report.rules[0].format, 'tag');
    assert.equal(result.report.rules[0].matchCount, 2);
});

test('标签名必须配对，错误输入会说明不要填写尖括号（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const unmatched = filterJudgeText('<content>正文</other>', {
        preprocessRules: [{ mode: 'extract', format: 'tag', pattern: 'content', enabled: true }],
    });
    assert.equal(unmatched.report.fallback, true);
    assert.throws(
        () => validatePreprocessRules([{ id: 'bad-tag', mode: 'exclude', format: 'tag', pattern: '<secrets>', enabled: true }]),
        /bad-tag.*标签名无效.*不要填写尖括号/,
    );
});

test('规则清洗保留顺序并规范启停、输入方式和类型（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const rules = normalizePreprocessRules([
        { id: 'a', mode: 'extract', pattern: ' a ', enabled: true },
        { id: 'b', mode: 'unknown', pattern: 'b', enabled: false },
        { id: 'c', mode: 'exclude', format: 'tag', pattern: ' secrets ', enabled: true },
    ]);
    assert.deepEqual(rules, [
        { id: 'a', mode: 'extract', format: 'regex', pattern: 'a', enabled: true },
        { id: 'b', mode: 'exclude', format: 'regex', pattern: 'b', enabled: false },
        { id: 'c', mode: 'exclude', format: 'tag', pattern: 'secrets', enabled: true },
    ]);
});

const clockMarker = '<!-- SDC-start | date=2026-09-14 | weekday=周一 | time=21:47 -->';

test('折叠块的展开属性不影响读数，排除 details 时一并移除本地时间标记（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const closed = `前文<details><summary>小标题</summary>${clockMarker}段落</details>后文`;
    const opened = closed.replace('<details>', '<details open>');
    const visible = filterJudgeText(closed, { includeClockBody: true });
    assert.match(visible.text, /前文 小标题 段落 后文/);
    assert.doesNotMatch(visible.text, /SDC-start/);
    assert.ok(visible.clockBody.includes(clockMarker));
    assert.equal(filterJudgeText(closed).text, visible.text);
    const openedResult = filterJudgeText(opened, { includeClockBody: true });
    assert.equal(openedResult.text, visible.text);
    assert.equal(openedResult.clockBody, visible.clockBody);
    const excluded = filterJudgeText(closed, {
        includeClockBody: true,
        preprocessRules: [{ mode: 'exclude', format: 'tag', pattern: 'details' }],
    });
    assert.equal(excluded.text, '前文 后文');
    assert.equal(excluded.clockBody, excluded.text);
    assert.equal('clockBody' in filterJudgeText(closed), false);
});

test('时间评论不改变正则捕获，只有落在实际保留片段中的时间才进入本地时钟（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const outsideMarker = clockMarker.replace('21:47', '20:00');
    const raw = `${outsideMarker} @left${clockMarker}right@ 其他`;
    const keeping = [{ mode: 'extract', pattern: '/@(left right)@/g' }];
    const included = filterJudgeText(raw, { includeClockBody: true, preprocessRules: keeping });
    assert.equal(included.text, 'left right');
    assert.equal(included.clockBody, `left ${clockMarker} right`);
    assert.deepEqual(included.report, filterJudgeText(raw, { preprocessRules: keeping }).report);
    const excluding = [...keeping, { mode: 'exclude', pattern: '/left /g' }];
    const excluded = filterJudgeText(raw, { includeClockBody: true, preprocessRules: excluding });
    assert.equal(excluded.text, 'right');
    assert.equal(excluded.clockBody, 'right');
});

test('本地时钟不读取脚本、样式、普通注释、机器块和标记样式的转义文字（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const raw = [
        '<!-- 普通注释：时间：2026年9月14日 11:00 -->',
        `<script>${clockMarker}时间：2026年9月14日 12:00</script>`,
        `<style>${clockMarker}时间：2026年9月14日 13:00</style>`,
        `<角色状态集>${clockMarker}时间：2026年9月14日 14:00</角色状态集>`,
        clockMarker.replace('<', '&lt;').replace('>', '&gt;'),
        '<p>时间：2026年9月14日 15:00</p>',
    ].join('\n');
    const result = filterJudgeText(raw, { includeClockBody: true });
    assert.equal(result.clockBody, '时间：2026年9月14日 15:00');
    assert.equal(result.text, result.clockBody);
});

test('只将完整且纯读的已知表达式交给宿主，阻断嵌套写操作与未知宏（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const pureNested = '{{getvar::{{getglobalvar::which}}}}';
    const calls = [];
    const actual = filterJudgeText([
        `甲${pureNested}`,
        '乙{{getvar::{{setvar::x::危险}}}}',
        '丙{{getvar::{{unknown::x}}}}',
        '丁{{.quota++}}{{$flag ||= yes}}{{deleteglobalvar::p}}',
        '戊{{unknown::x}}',
        '<!-- {{getvar::comment}} -->',
        '<script>{{getvar::script}}</script>',
        '<style>{{getvar::style}}</style>',
    ].join('\n'), {
        expandReadMacro(expression) {
            calls.push(expression);
            return 'nested-read';
        },
    });
    assert.deepEqual(calls, [pureNested]);
    assert.equal(actual.text, '甲nested-read\n乙\n丙\n丁\n戊{{unknown::x}}');
    assert.equal(actual.report.unresolvedReadMacros, 2);
});

test('展开先于标签过滤，空值、异常和未替换的读宏均不会进入判定正文（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const results = new Map([
        ['{{getvar::markup}}', '<content>保留正文</content>'],
        ['{{getvar::miss}}', undefined],
        ['{{getvar::stillLiteral}}', '{{getvar::stillLiteral}}'],
        ['{{getvar::partiallyNested}}', '{{getvar::unresolved}}'],
        ['{{getvar::counter}}', 0],
        ['{{getvar::bool}}', false],
    ]);
    const actual = filterJudgeText([
        '{{getvar::markup}}{{getvar::miss}}{{getvar::stillLiteral}}',
        '{{getvar::partiallyNested}}{{getvar::throw}}',
        '<content>{{getvar::counter}} {{getvar::bool}}</content>',
    ].join('\n'), {
        preprocessRules: [{ mode: 'extract', format: 'tag', pattern: 'content' }],
        expandReadMacro(expression) {
            if (!results.has(expression)) throw new Error('该值不可读取');
            return results.get(expression);
        },
    });
    assert.equal(actual.text, '保留正文\n\n0 false');
    assert.equal(actual.report.unresolvedReadMacros, 4);
    assert.equal(filterJudgeText('甲{{getvar::x}}乙').report.unresolvedReadMacros, 1);
});

test('只消费宿主返回值一次，返回的写宏文本也要剥离（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const calls = [];
    const result = filterJudgeText('开头{{getvar::value}}结尾', {
        expandReadMacro(expression) {
            calls.push(expression);
            return '变量正文{{setvar::x::危险}}{{getvar::unexpanded}}';
        },
    });
    assert.deepEqual(calls, ['{{getvar::value}}']);
    assert.equal(result.text, '开头变量正文{{getvar::unexpanded}}结尾');
    assert.equal(result.report.unresolvedReadMacros, 0);
});

test('变量更新块默认排除且可以关闭（v2 §12.1 正文预处理，自包含用例 R-TST-05）', () => {
    const raw = `甲<updateVariable scope="a">{{getvar::x}}${clockMarker}更新内容</updateVariable>乙`;
    const expandReadMacro = () => 12;
    const current = filterJudgeText(raw, { expandReadMacro, includeClockBody: true });
    assert.equal(current.text, '甲 乙');
    assert.equal(current.clockBody, current.text);
    const optOut = filterJudgeText(raw, { expandReadMacro, excludeVariableUpdates: false, includeClockBody: true });
    assert.equal(optOut.text, '甲 12 更新内容 乙');
    assert.ok(optOut.clockBody.includes(clockMarker));
});
