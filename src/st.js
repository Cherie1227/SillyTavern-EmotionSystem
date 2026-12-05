/*
 * 酒馆接口容器
 *
 * 为什么要有这个文件：
 *   扩展装在 public/scripts/extensions/third-party/<name>/ 下，
 *   而 src/ 里每多一层子目录，相对路径就要多一个 `..`。
 *   这类错误在浏览器里只表现为"扩展加载失败: [object Event]"，
 *   看不出是哪一行，排查成本极高。
 *
 * 所以规则定死：**只有 index.js 允许 import 酒馆模块**，
 * 其余所有文件通过这里拿接口。src/ 内部互相引用都是同层短路径。
 */

export const st = {
    /** getContext() */
    getContext: null,
    /** saveSettingsDebounced() */
    saveSettings: null,
    /** setExtensionPrompt() */
    setExtensionPrompt: null,
    /** getRequestHeaders() */
    getRequestHeaders: null,
    /** generateQuietPrompt() */
    generateQuietPrompt: null,
    /** eventSource（EventEmitter 实例） */
    eventSource: null,
    /** event_types 常量表 */
    eventTypes: null,
};

/** 由 index.js 在启动时调用一次 */
export function bindSt(api) {
    for (const [key, value] of Object.entries(api)) {
        if (key in st) st[key] = value;
    }
    const missing = Object.entries(st).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) {
        console.warn(`[情绪系统 v2] 以下接口未绑定：${missing.join('、')}`);
    }
    return st;
}

/** 简单断言，便于在开发期早失败 */
export function requireSt(name) {
    const value = st[name];
    if (!value) throw new Error(`酒馆接口 ${name} 未绑定（index.js 应调用 bindSt）`);
    return value;
}
