import { authorStatusPanels } from '../input/author-template.js';

const stageHeading = /(?:关系.*(?:阶段|进展|发展|进程)|(?:感情|情感|恋爱).*(?:发展|阶段|进阶)|阶段.*(?:感情|情感|恋爱))/u;
const stageOrdinal = '[一二三四五六七八九十\\d]+';
const numberedStage = new RegExp('^\\s*[【\\[]\\s*(?:阶段\\s*(' + stageOrdinal + ')|第\\s*(' + stageOrdinal
    + ')\\s*阶段)\\s*[：:]\\s*([^】\\]\\n]+)[】\\]]', 'gmu');
const chineseOrdinals = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const orderedNames = /^\s*【([^】\n]+(?:期|阶段))】\s*$/gmu;
const initialStageWords = /(?:起始|初始)(?:关系|感情|情感)?(?:阶段)?(?:设)?(?:为|是|[：:])\s*[「『“"【]?/gu;
const namedRelationTitle = /(?:对|与|和|跟|面向)\s*[^\n，。；：]+?\s*的\s*(?:关系|态度|感情|情感|恋爱)/u;
const stageKey = /^(?:当前阶段|(?:关系|感情|情感|恋爱|交往)阶段)$/u;
const relationNumberKey = /^(?:攻略|好感|试探|亲密|信任|依恋|友情|爱情|羁绊|心动|恋爱)(?:值|度|分|进度)$/u;
const escapeRegex = value => value.replace(/[.*+?^$${}()|[\]\\]/g, '\\$&');

function validEntry(entry) {
    return entry && entry.enabled !== false && entry.disable !== true && entry.disabled !== true
        && typeof entry.content === 'string' && entry.content.trim();
}

function collectEntries(card, linkedBooks) {
    const sources = [];
    function add(book, rows, embedded = false) {
        if (!rows || typeof rows !== 'object') return;
        for (const [index, entry] of Object.entries(rows)) {
            if (!validEntry(entry)) continue;
            const sourceId = JSON.stringify([embedded ? 'card' : 'worldbook', book, String(entry.id ?? entry.uid ?? index)]);
            const title = [entry.comment, entry.title, entry.name]
                .find(value => typeof value === 'string' && value.trim()) ?? '';
            sources.push({ sourceId, title, text: entry.content });
        }
    }
    const data = card.data ?? card;
    const embedded = data.character_book;
    add(card.avatar, embedded?.entries, true);
    for (const book of Array.isArray(linkedBooks) ? linkedBooks : []) {
        if (typeof book?.name === 'string' && book.name.trim()) add(book.name, book.entries);
    }
    return sources;
}

function playerReference(currentUserName) {
    const names = ['\\{\\{\\s*user\\s*\\}\\}', 'user(?![a-z\\d_])', '当前玩家', '玩家', '当前用户', '用户'];
    if (typeof currentUserName === 'string' && currentUserName.trim()) names.push(escapeRegex(currentUserName.trim()));
    const target = '(?:' + names.join('|') + ')';
    return new RegExp('(?:对|与|和|跟|面向)\\s*' + target
        + '\\s*(?:的\\s*)?(?:(?:真实|当前|初始|相互|' + stageOrdinal + '阶段)\\s*)?(?:关系|态度|感情|情感|恋爱阶段)', 'iu');
}

/** An author rule must specify that its ordered stages concern the current player. */
function declarationOf(source, directedAtPlayer) {
    if (!stageHeading.test(source.title)) return null;
    const titleNamesTarget = namedRelationTitle.test(source.title);
    if (!directedAtPlayer.test(titleNamesTarget ? source.title : source.title + '\n' + source.text)) return null;
    const numbered = [...source.text.matchAll(numberedStage)];
    if (numbered.length) {
        const stages = [];
        for (const [, after, before, rawName] of numbered) {
            const rawOrdinal = after ?? before;
            const ordinal = /^\d+$/u.test(rawOrdinal) ? Number(rawOrdinal) : 1 + chineseOrdinals.indexOf(rawOrdinal);
            const name = rawName.trim();
            if (stages[ordinal - 1] === name) continue;
            if (!name || ordinal !== stages.length + 1 || stages.includes(name)) return { conflict: true };
            stages.push(name);
        }
        return { stages };
    }
    const names = [...new Set(Array.from(source.text.matchAll(orderedNames), ([, name]) => name.trim()))];
    return names.length ? { stages: names } : null;
}

function initialsOf(text, stages) {
    return Array.from(text.matchAll(initialStageWords), match => {
        const prefix = text.slice(0, match.index).split(/[。？！；;\n]/u).at(-1);
        if (/假如|假设|如果|例如|举例|示例|并非|不以/u.test(prefix)) return null;
        const tail = text.slice(match.index + match[0].length);
        const names = stages.filter(name => tail.startsWith(name)
            && /^(?:$|[\s，,。；;、）)】\]」』”"!！?？])/u.test(tail.slice(name.length)));
        return names.length === 1 ? names[0] : null;
    }).filter(Boolean);
}

function fieldsOf(text, stages) {
    const result = new Map();
    const conflicts = new Set();
    const cells = authorStatusPanels(text).flatMap(panel => panel.cells);
    for (const { key, value: placeholder, structured } of cells) {
        if (!structured || !/\[[^\]]+\]|\{\{[^}]+\}\}/u.test(placeholder)) continue;
        let kind;
        if (stages?.length && stageKey.test(key) && /阶段/u.test(placeholder)) kind = 'stage';
        if (relationNumberKey.test(key) && /(?:值|数字|数值|[\]］]\s*[%％])/u.test(placeholder)) kind = 'number';
        if (!kind) continue;
        if (result.has(key)) conflicts.add(key);
        else result.set(key, { key, kind });
    }
    return [...result.values()].filter(item => !conflicts.has(item.key));
}

/**
 * Collect only sources bound to the owning character. Status markup and rules
 * are treated as data. Values come from the active reply, never the templates.
 */
export function collectAuthorLedgerSources(card, { linkedBooks = [], currentUserName } = {}) {
    if (typeof card?.avatar !== 'string' || !card.avatar.trim()) return null;
    const sources = collectEntries(card, linkedBooks);
    const directedAtPlayer = playerReference(currentUserName);
    const declarations = sources.flatMap(source => {
        const declaration = declarationOf(source, directedAtPlayer);
        return declaration ? [{ ...declaration, text: source.text }] : [];
    });
    const stageSets = new Map(declarations.filter(item => item.stages)
        .map(({ stages }) => [JSON.stringify(stages), stages]));
    const stageConflict = declarations.some(item => item.conflict) || stageSets.size > 1;
    const stages = stageConflict ? undefined : [...stageSets.values()][0];
    const templates = [];
    const seen = new Set();
    for (const { sourceId, text } of sources) {
        if (seen.has(text)) continue;
        seen.add(text);
        const fields = fieldsOf(text, stages);
        if (fields.length) templates.push({ sourceId, text, fields });
    }
    if (!templates.length && !stages && !stageConflict) return null;

    const relevant = stages ? [...declarations, ...templates.filter(template =>
        template.fields.some(field => field.kind === 'stage'))] : [];
    const initials = new Set(relevant.flatMap(({ text }) => initialsOf(text, stages)));
    return {
        characterId: card.avatar, templates, ...(stages && { stages }),
        ...(stageConflict && { stageConflict: true }),
        ...(initials.size === 1 && { initialStage: [...initials][0] }),
    };
}
