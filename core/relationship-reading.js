const levels = {
    liking: [
        [10, /(?:略|稍|有一点|有一丝)(?:微|有)?好感/u],
        [-10, /(?:略|稍|有一点)(?:微|有)?反感/u],
        [90, /极为喜欢|极其喜欢|特别特别喜欢/u],
        [-90, /极为反感|极其反感|厌恶至极/u],
        [64, /很喜欢|非常喜欢|十分喜欢/u],
        [-64, /很反感|非常反感|十分反感/u],
        [34, /(?:已经|确实|一直|早就)?有(?:些)?好感/u],
        [-34, /(?:确实|已经|产生了?|感到)反感/u],
    ],
    trust: [
        [10, /略有信任|稍微信任|多少能信得过/u],
        [-10, /略有疑虑|稍有疑虑|稍有不信任/u],
        [90, /信任极深|完全信任|毫无保留地信任/u],
        [-90, /极(?:其|为)不信任|全然不信任/u],
        [64, /高度信任|很信任|非常信任|十分信任/u],
        [-64, /明显不信任|非常不信任|十分不信任/u],
        [34, /比较信任/u],
        [-34, /(?:已经|明确|直说|从来)不信任/u],
    ],
    care: [[30, /偶尔惦记|偶有牵挂/u], [67, /经常挂念|反复惦记|常常挂在心上/u]],
};

const romanticIntent = /恋心|恋慕|心动|动心|爱上|爱慕|暗恋|只爱|(?:想|愿|想象|希望)[^。！？；]{0,20}(?:和|跟|与|同)[^。！？；]{0,14}(?:交往|约会|谈恋爱)|(?:想|愿|想象|希望)[^。！？；]{0,22}(?:做恋人|成为恋人|以恋人(?:的)?身份)|(?:恋人|约会对象)[^。！？；]{0,14}(?:是我|是自己|换成我)|\b(?:in love with|a crush on|romantically drawn to)\b/iu;
const platonicOnly = /(?<!不)(?:只|仅)(?:是|把.{0,12}当(?:作)?)(?:普通|一般)?朋友|没有(?:恋爱|交往|约会)(?:的)?(?:意愿|想法)|(?:从无|并无|无任何|毫无|没有)(?:浪漫)?(?:恋慕|心动)/u;
const covert = /不自知|尚未意识到|还没意识到|没意识到|没有意识到|未察觉|没察觉|没发现自己|把.{0,18}(?:偏爱|心动|在意|喜欢).{0,10}(?:当作|当成|理解成|误认为)/u;
const selfRecognition = /意识到.{0,25}(?:动心|心动|喜欢|爱上|恋慕|爱慕)|承认.{0,20}(?:动心|心动|喜欢|爱上|恋慕|爱慕)|明白自己.{0,18}(?:动心|心动|喜欢|爱上|恋慕|爱慕)/u;
const explicitlyAbsent = {
    resentment: /(?:从未|从不|从无|并无|并不|不再|早已不|已经不|毫无|没(?:有)?|无任何)(?:(?:曾|真(?:正)?|再|丝毫|半点|任何|一丝|一点)(?:有过?|感到|产生)?){0,2}(?:怨恨|记恨|积怨|怨气|恨意|怨着|恨着|恨(?!不得))|不(?:怨恨|记恨)|(?:并未|并没有|没有)(?:留下|剩下|保留)(?:任何|一丝|半点)?(?:怨恨|积怨|恨意|余恨)|(?:旧怨|怨气|怨恨)(?:现在|已经|终于|已)?(?:彻底|完全|渐渐)?(?:尽消|消散|消除|放下|全无)/u,
    romance: platonicOnly,
    care: /(?:完全不|毫不|从未|并不|没有|不再)(?:(?:曾|真正|再|丝毫|半点|任何|一丝|一点)(?:有|产生)?){0,2}(?:牵挂|挂念|惦记)/u,
    liking: /(?:好感|好恶)(?:上|为|是|保持)?中立|无好恶|既不喜欢也不反感|既无好感也无反感/u,
    trust: /信任(?:度|值|上)?(?:为|是|保持)?中立|不偏信也不怀疑|既不信任也不怀疑|既没信任也没怀疑/u,
};
const namedMetric = {
    liking: '好感(?:度|值)?|affection|liking', trust: '信任(?:度|值)?|trust(?: score)?',
    care: '(?:长期)?牵挂(?:度|值)?|(?:lasting )?concern',
    romance: '(?:恋慕|心动)(?:度|值)?|romance(?: score)?', resentment: '(?:长期)?怨恨(?:度|值)?|resentment(?: score)?',
};

const semantic = {
    liking: {
        positive: /好感|喜欢|欣赏|亲近感|(?:相处|在一起)[^。！？；，]{0,8}(?:自在|自然|舒心)|\b(?:likes?|fond of|affection for)\b/iu,
        negative: /反感|讨厌|厌恶|不喜(?:欢)?|(?:相处|待在一起)[^。！？；，]{0,8}(?:不自在|不舒服)|\b(?:dislikes?|aversions?)\b/iu,
        stronger: /极(?:其|为)喜欢|极(?:其|为)反感|厌恶至极/u,
        durable: /偏爱|稳定的态度|(?:始终|一直)[^。！？；，]{0,10}(?:喜欢|厌恶|反感)|不止一次[^。！？；，]{0,12}(?:喜欢|反感)/u,
        limit: 34,
    },
    trust: {
        positive: /信任|信赖|信得过|信得来|信服|信心|(?:更|越发|逐渐|完全|很)放心|\b(?:trusts?|confidence in)\b/iu,
        negative: /不信任|不信赖|不相信|信不过|不放心|防备|戒备|疑虑|怀疑|\b(?:mistrusts?|distrusts?)\b/iu,
        stronger: /完全信任|信任极深|毫无保留地信任|深信不疑|全然不信任|不信任到极点/u,
        durable: /多年来[^。！？；，]{0,10}(?:信任|信赖|提防|防备)|始终[^。！？；，]{0,10}(?:信任|信赖|提防|防备)/u,
        limit: 34,
    },
    care: {
        positive: /牵挂|挂念|惦记|挂在心(?:上|头)|放心不下|(?:常常|时时|一直|仍然|总在)(?:想着|担忧)[^。！？；，]{0,18}(?:近况|安危|健康)|\b(?:keeps worrying about|often thinks about|cannot stop worrying about)\b/iu,
        stronger: /(?:经年|多年|日日|时时|日夜|始终)[^。！？；，]{0,12}(?:牵挂|挂念|惦念)|深为牵挂|牵挂极深|始终放心不下/u,
        durable: /常常|反复|频频|经常|时时|日夜|始终|从未放下|从未中断|持续|隔了[^。！？；，]{1,10}也不改/u,
        limit: 50,
    },
    romance: {
        positive: romanticIntent,
        stronger: /恋慕极深|爱得刻骨|相爱至深|至死不渝|矢志不渝|(?:多年|数年|长久)[^。！？；，]{0,12}(?:爱慕|恋慕|深爱)|\b(?:deeply in love|love of (?:his|her|their) life)\b/iu,
        limit: 67,
    },
    resentment: {
        positive: /怨恨|记恨|积怨|旧怨|积恨|余恨|恨意|恨火|怨着|恨着|怨了[^。！？；，]{0,8}(?:年|月)|不甘和恨|憎恨|长期怨气|\b(?:resentment|grudge|resents?)\b/iu,
        stronger: /怨恨入骨|积恨至深|恨之入骨|仇恨深重|\b(?:deep-seated resentment|a bitter, unrelenting grudge)\b/iu,
        durable: /长期|持续|多年来|这些年|[\d一二两三四五六七八九十数半多几]+年|[\d一二两三四五六七八九十数半多几]+个月|积怨|积恨|旧怨|一直有很深的怨恨|至今未消/u,
        limit: 50,
    },
};
const resentmentElsewhere = /(?:怨恨|记恨|憎恨|恨)(?:着|的是|的(?:只是|仅是))?(?:自己|命运|(?:这样|这种|这个|这场|那段|这段)(?:的)?(?:处境|遭遇|关系|事件|错误|不公))|(?:怨恨|记恨|恨意|怨气|憎恨)[^。！？；，]{0,10}(?:指向|源于|冲着|都给了)(?:自己|命运|这种处境|这场遭遇)/u;
const comparative = /(?:比(?:从前|以前|过去|之前|昨天|上次)|相比(?:从前|以前|过去|之前)|(?:更加|更)(?:信任|喜欢|在意|放心|反感|怨恨))/u;
const directNegative = /(?:没有|毫无|并非|并不|不再|从未|从不)(?:略有|很|非常|比较|有)?(?:好感|反感|喜欢|信任|恋慕|爱慕|怨恨|牵挂)/u;
const negatedAversion = /(?:没有|毫无|并非|并不|不再|从未|从不|不)(?:很|非常|比较|有)?(?:反感|讨厌|厌恶|防备|戒备|疑虑|怀疑)/u;
const hypothetical = /(?:如果|假如|倘若|若是|设想|举例说明|例如|假定|假设)[^。！？；]{0,40}(?:就|才|会|可以)|(?:是否|会不会|能不能)[^。！？；，]{0,8}(?:喜欢|信任|牵挂|恋慕|怨恨)|(?:示例|样例|模板)\s*[:：]/u;
const constrainedDelegation = /(?:把|将)[^。！？；，]{0,40}(?:托付给|交给|交到|递给|交由)[^。！？；，]{1,22}(?:[。！？；，][^。！？；，]{0,30})?[。！？；，]?[^。！？；，]{0,12}(?:没(?:有|再)?(?:叫人跟着|派人|要求汇报)|不(?:再)?(?:跟着|监视|监督|复核)|独立(?:处理|保管|决定)|全权负责)|(?:终于|主动|首次)(?:把|将)[^。！？；，]{0,35}(?:唯一|原本保留|原先自己)[^。！？；，]{0,20}(?:交给|交到|托付给|交由)/u;
const socialEase = /(?:觉得|感觉|发现)(?:和|与|跟)[^。！？；，]{1,23}(?:自在|舒心|放松|不舒服|不自在)/u;

function exactReadings(quote, field) {
    const pattern = new RegExp(`(?:${namedMetric[field]})\\s*(?:的)?\\s*(?:当前|实际|明确|初始(?:值)?|现值|起点)?\\s*(?:为|是|等于|is\\b|[:：=])?\\s*([+−-]?\\d+(?:\\.\\d+)?)(?:分)?(?=[\\s。！？；，、:;,.!?)]|$)(?!\\s*[~～至—–-]\\s*[+−-]?\\d)`, 'giu');
    return new Set([...quote.matchAll(pattern)].map(match => Number(match[1].replace('−','-'))));
}

function metricCondition(quote, field) {
    return new RegExp(`(?:${namedMetric[field]})\\s*(?:的)?\\s*(?:为|是|等于|超过|大于|低于|不少于|达到|[:：=<>])?\\s*[+−-]?\\d+(?:\\.\\d+)?\\s*(?:分)?\\s*(?:时|才能|才可|才会|以上|以下)`, 'iu').test(quote);
}

function romanceAwareness(quote) {
    if (covert.test(quote)) return 'unaware';
    return selfRecognition.test(quote) ? 'aware' : '';
}

// Model text is a proposal. Preserve a relative observation as relative,
// and only attach a narrative estimate to evidence about that actual metric.
export function groundRelationshipReading(row, { story = false } = {}) {
    if (!row || row.owner === 'external' || row.kind === 'author_delta' || !Object.hasOwn(namedMetric,row.field)) return row;
    const quote = String(row.quote || '').normalize('NFKC');
    if (row.field === 'trust'
        && (/(?:想|以为|猜测|猜)[，,：: ]*(?:她|他|对方)[^。！？；]{0,26}(?:信任|相信|信得过)自己/u.test(quote)
            || !row.scope && /(?:这一(?:次|笔|份)|这(?:个|件)事)[^。！？；]{0,20}(?:但|而|只有|仅)[^。！？；]{0,14}(?:总账|其余|别的|其他)/u.test(quote))) return null;
    const awareness = row.field === 'romance' ? romanceAwareness(quote) : '';
    const { awareness: ignored, ...candidate } = row;
    if (awareness) candidate.awareness = awareness;
    if (!story && candidate.owner === 'generic' && candidate.scale === 'intensity100' && !semantic[candidate.field].negative) {
        candidate.scale = 'signed';
    }
    const absolute = story ? candidate.kind === 'absolute' : Number.isFinite(candidate.value);
    const stated = absolute ? exactReadings(quote, candidate.field) : new Set();
    const exact = stated.size === 1 && stated.has(candidate.value);
    const assumed = hypothetical.test(quote) || metricCondition(quote, candidate.field);
    if (exact && !assumed) return { ...candidate, estimated: false };
    if (stated.size || candidate.subjectSide === 'user' && absolute || absolute && row.owner === 'card') return null;
    // A description of a scale or its speed can be retained without supplying a reading.
    if (!story && !absolute) return candidate;
    if (assumed || row.field === 'resentment' && resentmentElsewhere.test(quote)) return null;
    if (candidate.value === 0) {
        return explicitlyAbsent[candidate.field].test(quote) ? { ...candidate, estimated: false } : null;
    }
    if (absolute && candidate.estimated === false) return null;
    const field = semantic[candidate.field];
    const delegated = story && candidate.field === 'trust' && candidate.scope && constrainedDelegation.test(quote);
    const negative = field.negative?.test(quote);
    const ordinary = !absolute && candidate.field === 'liking' && candidate.kind === 'weak' && socialEase.test(quote);
    const positive = delegated || ordinary || field.positive.test(quote);
    const absent = explicitlyAbsent[candidate.field].test(quote);
    if (absent && !awareness && (absolute || candidate.direction !== -1)) return null;
    if (negative && negatedAversion.test(quote) && !positive && !absent) return null;
    if (!positive && !negative || directNegative.test(quote) && !negative && !absent) return null;
    if (!absolute) return candidate;
    if (candidate.value < 0 ? !negative : !positive || negative && !positiveWithoutNegation(quote, field)) return null;
    const calibrated = levels[candidate.field]?.find(([, wording]) => wording.test(quote));
    if (calibrated && Math.sign(calibrated[0]) === Math.sign(candidate.value) && !directNegative.test(quote)) {
        return { ...candidate, value: calibrated[0], estimated: true };
    }
    if (story && comparative.test(quote)) {
        return candidate.direction ? { ...candidate, kind: 'relative', value: null, estimated: true } : null;
    }
    if (candidate.field === 'romance' && !field.stronger.test(quote) && candidate.value > 67) {
        return { ...candidate, value: 50, estimated: true };
    }
    if (Math.abs(candidate.value) >= 85 && !field.stronger.test(quote)) return null;
    const limit = field.stronger.test(quote) ? 100 : field.durable?.test(quote) ? 82 : field.limit;
    return { ...candidate, value: Math.sign(candidate.value) * Math.min(Math.abs(candidate.value), limit), estimated: true };
}

function positiveWithoutNegation(quote, field) {
    return quote.split(/[。！？；，,]/u).some(clause => field.positive.test(clause) && !field.negative.test(clause));
}
