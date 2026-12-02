export const STORAGE_KEY = 'emotion_system_v1';
export const SCHEMA_VERSION = 1;
export const EXTENSION_VERSION = '0.2.0';

export const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    injectionEnabled: true,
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
    maxInjectionChars: 3500,
    padHalfLifeMinutes: 180,
    aftershockMultiplier: 0.5,
    independentApiEnabled: false,
    apiProfiles: [],
    activeApiProfileId: '',
    apiEndpoint: '',
    apiModel: '',
    apiKey: '',
    rememberApiKey: false,
    apiTimeoutMs: 60000,
    debugMode: false,
});

export const EMOTION_BANDS = Object.freeze([
    { max: 10, growth: 0.6, repair: 1.5, halfLifeMinutes: 60 },
    { max: 30, growth: 0.8, repair: 1.25, halfLifeMinutes: 180 },
    { max: 60, growth: 1.0, repair: 1.0, halfLifeMinutes: 480 },
    { max: 80, growth: 1.2, repair: 0.75, halfLifeMinutes: 1440 },
    { max: 99, growth: 1.5, repair: 0.4, halfLifeMinutes: 4320 },
    { max: 100, growth: 0, repair: 0.4, halfLifeMinutes: 4320 },
]);

const definition = (id, label, criticalType, group) => Object.freeze({ id, label, criticalType, group });

export const EMOTION_DEFINITIONS = Object.freeze([
    definition('joy', '喜悦', 'state', '愉悦与修复'),
    definition('security', '安心', 'state', '愉悦与修复'),
    definition('contentment', '满足', 'state', '愉悦与修复'),
    definition('gratitude', '感激', 'state', '愉悦与修复'),
    definition('attachment', '眷恋', 'state', '关系与趋近'),
    definition('trust', '信任', 'state', '关系与趋近'),
    definition('anticipation', '期待', 'state', '关系与趋近'),
    definition('desire', '渴望', 'release', '关系与趋近'),
    definition('curiosity', '好奇', 'state', '关系与趋近'),
    definition('fear', '恐惧', 'release', '威胁、防御与排斥'),
    definition('anxiety', '焦虑', 'release', '威胁、防御与排斥'),
    definition('vigilance', '戒备', 'release', '威胁、防御与排斥'),
    definition('anger', '愤怒', 'release', '威胁、防御与排斥'),
    definition('disgust', '厌恶', 'release', '威胁、防御与排斥'),
    definition('contempt', '轻蔑', 'release', '威胁、防御与排斥'),
    definition('sadness', '悲伤', 'release', '失落与自我评价'),
    definition('hurt', '委屈', 'release', '失落与自我评价'),
    definition('disappointment', '失望', 'release', '失落与自我评价'),
    definition('loneliness', '孤独', 'release', '失落与自我评价'),
    definition('helplessness', '无助', 'release', '失落与自我评价'),
    definition('guilt', '愧疚', 'release', '失落与自我评价'),
    definition('shame', '羞耻', 'release', '失落与自我评价'),
    definition('regret', '后悔', 'release', '失落与自我评价'),
    definition('jealousy', '嫉妒', 'release', '社会比较与复合'),
    definition('envy', '羡慕', 'release', '社会比较与复合'),
    definition('resentment', '怨恨', 'release', '社会比较与复合'),
]);

export const EMOTION_BY_ID = Object.fromEntries(EMOTION_DEFINITIONS.map((item) => [item.id, item]));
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
