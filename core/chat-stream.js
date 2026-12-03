// OpenAI-compatible gateways can return regular JSON even when streaming is requested.
export function completionText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.map(part => typeof part === 'string' ? part : part?.text || '').join('');
}

export class CompletionError extends Error {
    constructor(message, outcome = 'invalid-response') {
        super(message);
        this.outcome = outcome;
    }
}

export function checkFinish(reason) {
    if (reason === 'length') throw new CompletionError('服务端因输出长度限制停止，判定未完成。', 'incomplete-response');
    if (reason === 'content_filter') throw new CompletionError('服务端过滤了判定输出。', 'incomplete-response');
}

function eventReader(progress) {
    let partialLine = '', skipLineFeed = false, fields = [], eventName = '';
    let content = '', done = false, finish = null, model;
    function dispatch() {
        const data = fields.join('\n');
        const type = eventName;
        fields = [];
        eventName = '';
        if (!data.trim() || type === 'ping' || type === 'heartbeat') return;
        if (data.trim() === '[DONE]') { done = true; return; }
        let packet;
        try { packet = JSON.parse(data); }
        catch { throw new CompletionError('流式响应中有无法解析的数据。'); }
        if (!packet || typeof packet !== 'object') throw new CompletionError('流式响应数据缺少判定内容。');
        if (type === 'error' || packet.error) {
            throw new CompletionError(String(packet.error?.message || packet.error || packet.message || '模型服务中止了流式响应。'), 'upstream-error');
        }
        const choice = Array.isArray(packet.choices) && packet.choices.find(item => item && (item.index === 0 || item.index == null));
        if (!choice) return;
        model = packet.model ?? model;
        checkFinish(choice.finish_reason);
        if (choice.finish_reason) finish = choice.finish_reason;
        if (choice.message?.content != null) content = completionText(choice.message.content);
        else content += completionText(choice.delta?.content);
    }
    function line(text) {
        if (!text) { dispatch(); return; }
        const match = /^(data|event): ?(.*)$/.exec(text);
        if (match?.[1] === 'data') fields.push(match[2]);
        if (match?.[1] === 'event') eventName = match[2];
    }
    return {
        get done() { return done; },
        append(chunk) {
            if (!chunk || done) return;
            if (skipLineFeed && chunk[0] === '\n') chunk = chunk.slice(1);
            skipLineFeed = chunk.endsWith('\r');
            const lines = chunk.split(/\r\n|\r|\n/);
            lines[0] = partialLine + lines[0];
            partialLine = lines.pop();
            for (const complete of lines) {
                line(complete);
                if (done) break;
            }
            progress?.(content.length);
        },
        result() {
            if (!done) { line(partialLine); dispatch(); }
            if (!done && !finish) throw new CompletionError('流式响应在结束标记前中断，未使用不完整的判定。', 'incomplete-response');
            return { model, choices: [{ message: { content }, finish_reason: finish }] };
        },
    };
}

export async function readStreamOrJson(response, { onOutput, progress } = {}) {
    let events, format;
    const raw = [];
    function append(chunk) {
        if (!chunk) return;
        // Some gateways omit or mislabel Content-Type. A chat JSON object and an
        // SSE field/comment have distinct first characters even on a chunk boundary.
        if (!format && chunk.trimStart()) {
            format = /^[:deir]/.test(chunk.trimStart()) ? 'sse' : 'json';
            if (format === 'sse') events = eventReader(progress);
        }
        if (onOutput || format !== 'sse') raw.push(chunk);
        events?.append(chunk);
    }
    const reader = response.body?.getReader?.();
    let eof = false;
    try {
        if (reader) {
            const decoder = new TextDecoder();
            while (!events?.done) {
                const next = await reader.read();
                if (next.done) { eof = true; append(decoder.decode()); break; }
                append(decoder.decode(next.value, { stream: true }));
            }
        } else {
            append(await response.text());
        }
        if (events) return events.result();
        try { return JSON.parse(raw.join('')); }
        catch { throw new CompletionError('接口响应不是有效 JSON。'); }
    } finally {
        if (reader && !eof) void reader.cancel().catch(() => {});
        reader?.releaseLock();
        if (onOutput) onOutput(raw.join(''));
    }
}
