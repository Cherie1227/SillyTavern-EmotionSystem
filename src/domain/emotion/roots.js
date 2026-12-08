export const EMOTION_LABELS = Object.freeze({
    anger: '愤怒', disgust: '厌恶', contempt: '轻蔑', envy: '嫉妒', sadness: '悲伤',
    disappointment: '失望', loneliness: '孤独', resignation: '认命', fear: '恐惧',
    anxiety: '焦虑', joy: '喜悦', relief: '宽慰', pride: '自豪', hope: '期待',
    attraction: '心动', shame: '羞耻', guilt: '内疚',
});
export const EMOTION_ROOT_IDS = Object.freeze(Object.keys(EMOTION_LABELS));
const idsByLabel = new Map(Object.entries(EMOTION_LABELS).map(([id, label]) => [label, id]));

export function emotionRootId(input) {
    if (typeof input !== 'string') return undefined;
    const name = input.trim();
    return Object.hasOwn(EMOTION_LABELS, name) ? name : idsByLabel.get(name);
}
