// Old judge responses contain words only. Recover the exact numbers used when they were written.
const legacyPad = new Map([['很低', -80], ['偏低', -40], ['中等', 0], ['偏高', 40], ['很高', 80]]);
const legacyMotion = new Map([
    ['无', 0], ['微弱', 5], ['背景', 20], ['中等', 45], ['明确', 70], ['强烈', 90], ['极强', 100],
]);

const padAxes = new Map([
    ['p', ['不悦', '愉悦']],
    ['a', ['低唤醒', '高唤醒']],
    ['d', ['掌控感低', '掌控感高']],
]);
export const CLEAR_PAD_MAGNITUDE = 20;
const padScale = [
    { min: 0, label: '接近中性' },
    { min: 5, label: '轻微' },
    { min: CLEAR_PAD_MAGNITUDE, label: '明显' },
    { min: 45, label: '强烈' },
    { min: 75, label: '极强' },
];
const motionScale = [
    { min: 0, label: '静止', activity: '明确静止、休息' },
    { min: 1, label: '细微动作', activity: '坐着打字、玩手柄，身体基本不动' },
    { min: 10, label: '原地轻活动', activity: '站着整理物品、伸手取放' },
    { min: 20, label: '轻量走动', activity: '室内来回走动、轻量家务' },
    { min: 30, label: '持续步行', activity: '持续步行、散步' },
    { min: 50, label: '较费力活动', activity: '快走、较费力的连续活动' },
    { min: 70, label: '慢跑强度', activity: '慢跑、快步上坡' },
    { min: 85, label: '高强度活动', activity: '持续快跑、高强度活动' },
    { min: 95, label: '接近极限', activity: '全力冲刺、接近极限的用力' },
];

function scaleGuide(scale, describe) {
    return scale.map((row, index) => {
        const max = index + 1 < scale.length ? scale[index + 1].min - 1 : 100;
        const range = row.min === max ? String(max) : `${row.min}～${max}`;
        return `${range} ${describe(row)}`;
    }).join('，');
}

export const realtimeScaleGuide = [
    'PAD 各轴分别返回 -100 到 100 的整数。p 表示不悦到愉悦，a 表示低唤醒到高唤醒，d 表示掌控感低到高。',
    `各轴按绝对值参考：${scaleGuide(padScale, row => row.label)}。接近中性以外，正负各有四档。`,
    `运动强度返回 0 到 100 的整数。参照：${scaleGuide(motionScale, row => row.activity)}。`,
].join('\n');

export function padReadingValue(value) {
    return Number.isInteger(value) && value >= -100 && value <= 100 ? value : legacyPad.get(value);
}

export function motionReadingValue(value) {
    return Number.isInteger(value) && value >= 0 && value <= 100 ? value : legacyMotion.get(value);
}

export function isPadReading(value) {
    return padReadingValue(value) !== undefined;
}

export function isMotionReading(value) {
    return motionReadingValue(value) !== undefined;
}

function scaleRow(scale, value) {
    for (let index = scale.length - 1; index > 0; index--) {
        if (value >= scale[index].min) return scale[index];
    }
    return scale[0];
}

export function padReadingLabel(axis, value) {
    const directions = padAxes.get(axis);
    if (!directions) return undefined;
    if (legacyPad.has(value)) return value;
    if (!Number.isFinite(value) || Math.abs(value) > 100) return undefined;
    const row = scaleRow(padScale, Math.abs(value));
    if (row.min === 0) return row.label;
    return `${directions[value < 0 ? 0 : 1]}（${row.label}）`;
}

export function motionReadingLabel(value) {
    if (legacyMotion.has(value)) return value;
    if (!Number.isFinite(value) || value < 0 || value > 100) return undefined;
    return scaleRow(motionScale, value).label;
}
