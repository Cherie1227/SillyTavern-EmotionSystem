/** Return an ordinary completion payload only when this request's SSE stream is complete. */
export class StreamFormatError extends Error {}

export function completionText(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return undefined;
    const text = [];
    for (const part of content) {
        if (part?.type !== 'text') continue;
        if (typeof part.text !== 'string') return undefined;
        text.push(part.text);
    }
    return text.join('');
}

// A relay may leave the connection open after a valid final choice. Allow a
// short window for the optional usage and DONE frames before closing the body.
const FINISHED_STREAM_TAIL_MS = 1000;

// A relay can forward a complete error envelope and keep its socket open.
// Inspect only protocol fields. Never search generated text for error words.
function failureEnvelope(packet) {
    if (packet?.error) return packet;
    if (packet?.type === 'error' || packet?.type === 'response.failed' || packet?.object === 'error'
        || (Array.isArray(packet?.choices) && packet.choices.some((choice, index) => (choice?.index ?? index) === 0 && choice?.finish_reason === 'error'))) {
        return { error:packet.response?.error || { message:'供应商返回生成错误' } };
    }
}

function completeFailure(text) {
    if (!text.trimEnd().endsWith('}')) return;
    try { return failureEnvelope(JSON.parse(text)); } catch { /* Still receiving a frame. */ }
}

class CompletionEvents {
    content = [];
    usage = null;
    finishReason;
    sawChoice = false;
    sawReasoning = false;
    done = false;
    errorPayload;
    line = '';
    previousCR = false;
    data = [];
    event = '';

    constructor(onContent) {
        this.onContent = onContent;
    }

    dispatch() {
        const data = this.data.join('\n');
        const event = this.event;
        this.data = [];
        this.event = '';
        if (event === 'error') {
            let message;
            try { message = JSON.parse(data); } catch { /* A plain-text error has no structured details. */ }
            this.errorPayload = message?.error ? message : { error: { message: '供应商返回流式错误' } };
            this.done = true;
            return;
        }
        if (!data.trim()) {
            return;
        }
        if (event === 'ping') return;
        if (data.trim() === '[DONE]') {
            this.done = true;
            return;
        }
        let packet;
        try { packet = JSON.parse(data); } catch {
            throw new StreamFormatError('流式数据帧不是完整 JSON');
        }
        const failure = failureEnvelope(packet);
        if (failure) {
            this.errorPayload = failure;
            this.done = true;
            return;
        }
        if (packet?.usage) this.usage = packet.usage;
        if (!Array.isArray(packet?.choices)) {
            if (packet?.usage) return;
            throw new StreamFormatError('流式数据帧缺少 choices');
        }
        const choice = packet.choices.find((item, index) => (item?.index ?? index) === 0);
        if (!choice) return;
        this.sawChoice = true;
        if (choice.delta?.reasoning_content || choice.delta?.reasoning || choice.message?.reasoning_content) this.sawReasoning = true;
        const snapshot = choice.delta?.content == null && choice.text == null ? choice.message?.content : undefined;
        const raw = choice.delta?.content ?? choice.text ?? snapshot;
        let content = completionText(raw);
        if (raw != null && content === undefined) throw new StreamFormatError('流式正文格式无效');
        if (snapshot != null && content && this.content.length) {
            const received = this.content.join('');
            if (!content.startsWith(received)) throw new StreamFormatError('流式正文与最终回包不一致');
            content = content.slice(received.length);
        }
        if (content) {
            if (this.finishReason) throw new StreamFormatError('结束标记后仍有流式正文');
            this.content.push(content);
            this.onContent?.(content);
        }
        if (choice.finish_reason != null) {
            const reason = String(choice.finish_reason).trim().toLowerCase();
            if (!['stop', 'length', 'content_filter', 'tool_calls', 'function_call'].includes(reason)
                || (this.finishReason && this.finishReason !== reason)) {
                throw new StreamFormatError('流式结束原因无效');
            }
            this.finishReason = reason;
        }
    }

    acceptLine(line) {
        if (line === '') { this.dispatch(); return; }
        if (line.trimStart().startsWith('{') && !this.data.length) {
            this.errorPayload = completeFailure(line);
            if (this.errorPayload) this.done = true;
            return;
        }
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /u, '');
        if (field === 'data') this.data.push(value);
        if (field === 'event') this.event = value;
    }

    push(text) {
        if (!text) return;
        if (this.previousCR && text.startsWith('\n')) text = text.slice(1);
        if (!text) { this.previousCR = false; return; }
        this.previousCR = text.endsWith('\r');
        const lines = text.split(/\r\n|[\r\n]/u);
        lines[0] = this.line + lines[0];
        this.line = lines.pop();
        for (const line of lines) {
            this.acceptLine(line);
            if (this.done) return;
        }
        // The last data line may have no newline, or no terminating blank line.
        // Accept only terminal protocol markers, never a prefix of generated content.
        if (this.event === 'ping') return;
        if (this.event === 'error') { this.dispatch(); return; }
        if (this.line.trimStart().startsWith('{') && !this.data.length) {
            this.errorPayload = completeFailure(this.line);
        } else {
            const tail = this.line.startsWith('data:') ? this.line.slice(5) : '';
            if ((!this.data.length && tail.trim() === '[DONE]')
                || (!tail && this.data.length === 1 && this.data[0].trim() === '[DONE]')) {
                this.done = true;
                return;
            }
            if (!(tail || this.data.at(-1))?.trimEnd().endsWith('}')) return;
            this.errorPayload = completeFailure([...this.data, tail].join('\n'));
        }
        if (this.errorPayload) this.done = true;
    }

    result() {
        if (!this.done) {
            if (this.line) this.acceptLine(this.line);
            this.dispatch();
        }
        if (this.errorPayload) return this.errorPayload;
        if (!this.done && !this.finishReason) throw new StreamFormatError('流式响应提前断开，未收到结束标记');
        return {
            choices: [{ message: { content: this.content.join('') }, finish_reason: this.finishReason }],
            usage: this.usage,
            ...(!this.content.length && { emptyStream:!this.sawChoice ? 'no-choice' : this.sawReasoning ? 'reasoning' : 'empty' }),
        };
    }
}

/** SillyTavern's relay can forward bytes without the provider's Content-Type. */
export async function readCompletionBody(response, signal, onContent) {
    const events = new CompletionEvents(onContent);
    const json = [];
    let mode;
    const consume = text => {
        if (!mode) {
            text = text.trimStart();
            if (!text) return;
            mode = text.startsWith('{') || text.startsWith('[') ? 'json' : 'events';
        }
        if (mode === 'json') {
            json.push(text);
            if (text.trimEnd().endsWith('}')) {
                events.errorPayload = completeFailure(json.join(''));
                if (events.errorPayload) events.done = true;
            }
        } else events.push(text);
    };
    const result = () => mode === 'json' && !events.errorPayload ? { text: json.join('') } : { payload: events.result() };
    if (!response.body?.getReader) {
        consume(await response.text());
        return result();
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let eof = false;
    let tailTimer;
    const cancel = () => { reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
        signal.throwIfAborted();
        while (!events.done) {
            const chunk = await reader.read();
            signal.throwIfAborted();
            if (chunk.done) {
                eof = true;
                consume(decoder.decode());
                break;
            }
            consume(decoder.decode(chunk.value, { stream: true }));
            if (events.finishReason && !events.done && tailTimer === undefined) {
                tailTimer = setTimeout(cancel, FINISHED_STREAM_TAIL_MS);
            }
        }
        return result();
    } finally {
        clearTimeout(tailTimer);
        signal.removeEventListener('abort', cancel);
        // cancel() is idempotent. Also close a body obtained after the signal had already fired.
        if (!eof) cancel();
        reader.releaseLock();
    }
}
