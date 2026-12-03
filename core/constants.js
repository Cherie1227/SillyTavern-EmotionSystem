import { DEFAULT_API_TIMEOUT_MS } from './api-profiles.js';

export const STORAGE_KEY = 'emotion_system_v1';
export const SCHEMA_VERSION = 2;
export const EXTENSION_VERSION = '0.6.10';

export const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    relationshipAutoAnalysis: true,
    injectionEnabled: true,
    injectHabits: true,
    trackNarrativeNpcs: true,
    historyLength: 12,
    maxUpdatedCharacters: 4,
    judgePreprocessRules: [
        { id: 'extract-content', mode: 'extract', format: 'tag', pattern: 'content', enabled: true },
        { id: 'exclude-secrets', mode: 'exclude', format: 'tag', pattern: 'secrets', enabled: true },
        { id: 'exclude-pocket-status', mode: 'exclude', format: 'tag', pattern: 'pocket_status', enabled: true },
        { id: 'exclude-summary', mode: 'exclude', format: 'tag', pattern: '摘要', enabled: true },
    ],
    injectionDepth: 2,
    maxInjectedCharacters: 3,
    maxInjectedEmotions: 4,
    maxInjectedDesires: 2,
    padHalfLifeMinutes: 180,
    aftershockMultiplier: 0.5,
    independentApiEnabled: false,
    apiProfiles: [],
    activeApiProfileId: '',
    apiEndpoint: '',
    apiModel: '',
    apiKey: '',
    rememberApiKey: false,
    apiTimeoutMs: DEFAULT_API_TIMEOUT_MS,
    debugMode: false,
});

export const EMOTION_BANDS = Object.freeze([
    { max: 10, growth: 0.6, repair: 1.5, halfLifeMinutes: 60 },
    { max: 30, growth: 0.8, repair: 1.25, halfLifeMinutes: 180 },
    { max: 60, growth: 1.0, repair: 1.0, halfLifeMinutes: 480 },
    { max: 80, growth: 1.2, repair: 0.75, halfLifeMinutes: 1440 },
    { max: 100, exclusive: true, growth: 1.5, repair: 0.4, halfLifeMinutes: 4320 },
    { max: 100, growth: 0, repair: 0.4, halfLifeMinutes: 4320 },
]);

const definition = (id, label, group, valence, appraisal, legacy = false) =>
    Object.freeze({ id, label, group, valence, appraisal, criticalType: 'state', legacy });

export const EMOTION_DEFINITIONS = Object.freeze([
    definition('joy', '愉悦', '当下体验与注意', 'positive', '当下体验带来的开心或轻快，可很轻微。'),
    definition('curiosity', '好奇', '当下体验与注意', 'mixed', '注意被信息缺口吸引，想知道或弄明白。'),
    definition('surprise', '惊讶', '当下体验与注意', 'mixed', '发生的事明显出乎角色预料。'),
    definition('boredom', '无聊', '当下体验与注意', 'negative', '眼前的事使角色难以投入，觉得乏味或盼有变化。'),
    definition('anticipation', '期待', '期待、获得与失去', 'positive', '对尚未来临的结果产生盼望。越珍视这个结果，也可能越担心落空。计划本身只说明打算。'),
    definition('contentment', '满足', '期待、获得与失去', 'positive', '角色在意的需要得到回应，觉得称心。'),
    definition('disappointment', '失望', '期待、获得与失去', 'negative', '角色察觉结果低于原有期待。若同时认为受到了不公对待，可以既失望又生气。'),
    definition('sadness', '悲伤', '期待、获得与失去', 'negative', '因为失落或珍视之物的失去感到难过。'),
    definition('security', '安心', '安危、负担与掌控', 'positive', '角色觉得眼下安全、稳妥或有所依靠。能依靠某人和仍担心某个结果可以同时成立。'),
    definition('anxiety', '焦虑', '安危、负担与掌控', 'negative', '不确定的风险或压力使角色牵挂不安，也可较弥散。'),
    definition('fear', '恐惧', '安危、负担与掌控', 'negative', '角色将某种可能或当前处境体验为威胁，产生惧怕。'),
    definition('helplessness', '无助', '安危、负担与掌控', 'negative', '觉得自己无从改变眼下的处境。'),
    definition('relief', '释然', '安危、负担与掌控', 'positive', '此前在意的忧虑、负担或纠结现在确有松解。得知风险解除时，释然可以与当下明示的余悸共存。'),
    definition('anger', '愤怒', '受阻、冒犯与排斥', 'negative', '因受到阻碍、侵犯或不公平对待而恼怒。'),
    definition('disgust', '厌恶', '受阻、冒犯与排斥', 'negative', '面对对象时感到排斥、嫌恶。'),
    definition('contempt', '轻蔑', '受阻、冒犯与排斥', 'negative', '因贬低对方的品质、能耐或做法而轻视。'),
    definition('pride', '自豪', '对自己的行为与形象的评价', 'positive', '把有价值的成就或表现归于自己，感到自豪。'),
    definition('guilt', '愧疚', '对自己的行为与形象的评价', 'negative', '自认伤害了他人、失约或未尽责任。'),
    definition('regret', '后悔', '对自己的行为与形象的评价', 'negative', '回看自己的选择，希望当时选了另一种做法。'),
    definition('shame', '羞耻', '对自己的行为与形象的评价', 'negative', '由处境或行为引发对自身的负面评价。'),
    definition('embarrassment', '尴尬', '对自己的行为与形象的评价', 'negative', '在当前社交处境感到难为情、不好自处。'),
    definition('tenderness', '温情', '联结、疏离与人际对待', 'positive', '受人或相处细节触动而生出柔和的亲近。'),
    definition('gratitude', '感激', '联结、疏离与人际对待', 'positive', '角色意识到自己受惠，并珍视对方的付出。'),
    definition('loneliness', '孤独', '联结、疏离与人际对待', 'negative', '角色想要的联结与眼前相处存在落差。'),
    definition('hurt', '受伤感', '联结、疏离与人际对待', 'negative', '因遭轻视、排斥、误解或不公对待而感到人际伤痛。'),
    definition('admiration', '欣赏', '对他人处境、品质与彼此位置的感受', 'positive', '对他人的品质、能力或行为由衷赏识。'),
    definition('compassion', '恻隐', '对他人处境、品质与彼此位置的感受', 'mixed', '他人的苦境触动了角色；照料行为本身也可能只源于职责。'),
    definition('envy', '羡慕', '对他人处境、品质与彼此位置的感受', 'mixed', '比较时在意别人拥有的机会、能力或条件，也希望自己拥有。'),
    definition('jealousy', '嫉妒', '对他人处境、品质与彼此位置的感受', 'negative', '关系位置受威胁，或比较激起带敌意的妒羡；注明角色在意什么。'),
]);

export const LEGACY_EMOTION_DEFINITIONS = Object.freeze([
    definition('attachment', '眷恋', '旧版记录', 'mixed', '旧版保存的眷恋。', true),
    definition('trust', '信任', '旧版记录', 'positive', '旧版保存的信任。', true),
    definition('desire', '渴望', '旧版记录', 'mixed', '旧版保存的通用渴望。', true),
    definition('vigilance', '戒备', '旧版记录', 'mixed', '旧版保存的戒备。', true),
    definition('resentment', '怨恨', '旧版记录', 'negative', '旧版保存的怨恨。', true),
]);

export const EMOTION_BY_ID = Object.freeze(Object.fromEntries(
    [...EMOTION_DEFINITIONS, ...LEGACY_EMOTION_DEFINITIONS].map((item) => [item.id, item]),
));
export const EMOTION_IDS = Object.freeze(EMOTION_DEFINITIONS.map((item) => item.id));
export const APPRAISAL_FIELDS = Object.freeze([
    'goalCongruence',
    'expectation',
    'agency',
    'norm',
    'demand',
    'coping',
    'relation',
]);
