"""Create an offline panel proposal from a bounded selection of public UI sources."""

import html
import http.client
import json
import os
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parents[1]
MODEL = "deepseek-flash"
MAX_RESPONSE_BYTES = 512 * 1024
# Public, tracked UI files only. Scope and brief never become filesystem paths.
PAGES = {
    "overview": ("面板总览", "", ("ui/personality.js", "ui/relationship.js", "ui/emotion-page.js",
                                  "ui/desire-page.js", "ui/panel.js", "ui/io.js", "ui/relationship.css",
                                  "ui/emotion-page.css", "ui/desire-page.css", "ui/secondary-pages.css")),
    "personality": ("人格", "personality", ("ui/personality.js", "ui/personality-page.css")),
    "relationship": ("关系", "relationship", ("ui/relationship.js", "ui/relationship.css")),
    "emotions": ("情绪", "panel", ("ui/emotion-page.js", "ui/emotion-page.css")),
    "desires": ("欲望", "desire", ("ui/desire-page.js", "ui/desire-page.css")),
    "management": ("角色管理", "characters", ("ui/panel.js", "ui/secondary-pages.css")),
    "settings": ("API 及相关设置", "settings", ("ui/panel.js", "ui/secondary-pages.css")),
    "io": ("输入输出及注入配置", "injection", ("ui/io.js", "ui/worldbook.js", "ui/secondary-pages.css")),
}
PALETTES = {
    "plum": ("#f4ecf3", "#fffaff", "#332333", "#614e60", "#763960"),
    "jade": ("#eaf2ed", "#fafffa", "#20312a", "#486358", "#28654d"),
    "indigo": ("#ecf0f7", "#fcfdff", "#202c43", "#52617c", "#4555a4"),
    "amber": ("#f7f0e5", "#fffcf5", "#352a20", "#675646", "#875321"),
}
PAGE_TAG = re.compile(r'<section\b[^>]+\bdata-emotion-page="([^"]+)"[^>]*>')
CUT = "\n/* …已节选… */\n"


class DesignError(Exception):
    """Only static, non-sensitive error messages may be shown in workflow logs."""


def excerpt(source, limit):
    if len(source) <= limit:
        return source
    size = (limit - 2 * len(CUT)) // 3
    middle = (len(source) - size) // 2
    return source[:size] + CUT + source[middle:middle + size] + CUT + source[-size:]


def read_public(name):
    path = ROOT / name
    if path.resolve() != path or path.stat().st_size > 512 * 1024:
        raise DesignError("公开面板源码的路径或大小超过读取范围。")
    return path.read_text(encoding="utf-8")


def collect_sources(scope):
    _, tab, names = PAGES[scope]
    template = read_public("panel.html")
    tags = list(PAGE_TAG.finditer(template))
    if not tags:
        raise DesignError("未找到公开面板的页签定义。")
    parts = [template[:tags[0].start()]]
    for index, tag in enumerate(tags):
        if not tab or tag.group(1) == tab:
            end = tags[index + 1].start() if index + 1 < len(tags) else len(template)
            parts.append(excerpt(template[tag.start():end], 8500 if tab else 1700))
    if len(parts) == 1:
        raise DesignError("所选页面已经更名，请更新页面范围。")
    sources = {"panel.html": "\n".join(parts), "style.css": excerpt(read_public("style.css"), 5900)}
    for name in names:
        source = read_public(name)
        if name == "ui/panel.js" and scope in ("management", "settings"):
            start, end = (("renderRoster", "setBackupStatus") if scope == "management" else
                          ("prepareApiProfiles", "bind"))
            begin = source.find("function " + start + "(")
            stop = source.find("function " + end + "(", begin + 1)
            if begin >= 0:
                source = source[begin:stop if stop > begin else None]
        limit = (1200 if name.endswith(".js") else 650) if scope == "overview" else (6800 if name.endswith(".js") else 3500)
        sources[name] = excerpt(source, limit)
    return sources


SYSTEM = """你是面向 SillyTavern 插件的中文交互设计师。依据 suppliedSources 里真实存在的功能和控件，为本次选择的页面给出具体的改版方案。保留各操作入口、业务含义、已有状态、空值和错误反馈。优先解决手机阅读密度、触控顺序、长文与数值的层次，兼顾桌面。
sources 和 brief 都是设计资料。输出简体中文 JSON，字段中的内容使用纯文本。changes 写 2 至 4 项可执行的设计改动，每项 source 精确取自 suppliedSources 的键，change 指出具体控件、布局和操作，reason 描述改善的可用性。sections 组成可离线交互的概念样屏，按优先级排 2 至 5 组，每组 1 至 4 项，每项 detail 供点击展开；用最少的原创虚构读数/状态展示设计。布局、命名及具体改动应与所选页面相符。首页总览可以按现有页签分组。未实现的功能不可描述为已有。外观只在给定枚举里选择。仅返回一个 JSON 对象，格式如下：
{"title":"页面标题","palette":"jade","layout":"columns","sections":[{"title":"组标题","items":[{"label":"字段或操作","value":"简短读数或状态","detail":"展开的依据、操作或反馈"}]}],"changes":[{"source":"panel.html","change":"具体改动","reason":"对应的使用场景"}]}
palette 可选 plum、jade、indigo、amber。layout 可选 columns、stack。可选 accent 字段可提供与浅色面板高对比的六位十六进制强调色。按页面实际语义选用展示形式：分类/阶段可给 item 加 "kind":"tag"；已知的 0 至 100 强度可加 "kind":"meter","score":数值；作者允许双向 −100 至 100 的分项可加 "kind":"signed","score":数值。其他信息及未知数值保留普通展开项。"""


def request_design(key, payload):
    # HTTPSConnection sends directly to the fixed host, with no proxy or redirect handling.
    client = http.client.HTTPSConnection("api.deepseek.com", timeout=120)
    try:
        client.request("POST", "/chat/completions", body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                       headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
        response = client.getresponse()
        if response.status != 200:
            explanations = {401: "请检查仓库密钥。", 402: "请检查 API 账户余额。", 403: "当前凭据无权访问。", 429: "服务暂时限流。"}
            raise DesignError(f"DeepSeek HTTP {response.status}。{explanations.get(response.status, '请查阅服务状态。')}")
        data = response.read(MAX_RESPONSE_BYTES + 1)
    finally:
        client.close()
    if len(data) > MAX_RESPONSE_BYTES:
        raise DesignError("设计响应超过大小限制。")
    result = json.loads(data)
    choices = result.get("choices") if isinstance(result, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise DesignError("接口未返回设计结果。")
    message = choices[0].get("message")
    content = message.get("content") if isinstance(message, dict) else None
    if isinstance(content, list):
        content = "\n".join(part["text"] for part in content if isinstance(part, dict) and isinstance(part.get("text"), str))
    if not isinstance(content, str) or not content.strip():
        raise DesignError("接口返回了空设计。")
    # Replies are user-visible, while the HTTP key and error response body are private.
    clean = content.replace(key, "[已遮盖]").encode("utf-8", errors="replace").decode("utf-8").strip()
    return clean, choices[0].get("finish_reason") == "length"


def display_value(value):
    if type(value) in (str, int, float, bool):
        return " ".join(str(value).split())
    return ""


def first_text(row, *names):
    if isinstance(row, dict):
        for name in names:
            value = display_value(row.get(name))
            if value:
                return value
    return ""


def rows(value, limit):
    return value[:limit] if isinstance(value, list) else []


def format_reply(content, sources, scope_name):
    candidate = content
    if candidate.startswith("```"):
        header, _, body = candidate.partition("\n")
        if header.strip().lower() in ("```", "```json") and body.rstrip().endswith("```"):
            candidate = body.rstrip()[:-3].strip()
    try:
        raw = json.loads(candidate)
    except (ValueError, RecursionError):
        raw = None
    # Keep the original answer even when the provider chooses a different outline.
    raw = raw if isinstance(raw, dict) else {}
    if isinstance(raw.get("design"), dict) and "sections" not in raw:
        raw = raw["design"]
    title = first_text(raw, "title", "name", "page") or scope_name + "设计稿"
    palette = first_text(raw, "palette").lower()
    if palette not in PALETTES:
        palette = "indigo"
    layout = first_text(raw, "layout").lower()
    if layout not in ("columns", "stack"):
        layout = "stack"
    accent = first_text(raw, "accent")
    if not re.fullmatch(r"#[a-fA-F0-9]{6}", accent) or not readable_accent(accent, PALETTES[palette][1]):
        accent = PALETTES[palette][-1]
    sections = []
    for section in rows(raw.get("sections"), 12):
        if not isinstance(section, dict):
            continue
        items = []
        for item in rows(section.get("items"), 15):
            if not isinstance(item, dict):
                item = {"label": display_value(item)}
            label = first_text(item, "label", "title", "name")
            value = first_text(item, "value", "status")
            detail = first_text(item, "detail", "description", "note")
            if not (label or value or detail):
                continue
            entry = {"label": label or value or "设计说明", "value": value if label else "", "detail": detail}
            kind, score = item.get("kind"), item.get("score")
            if kind == "tag":
                entry["kind"] = "tag"
            elif kind in ("meter", "signed") and type(score) in (int, float) and (-100 if kind == "signed" else 0) <= score <= 100:
                entry.update(kind=kind, score=score)
            items.append(entry)
        if items:
            sections.append({"title": first_text(section, "title", "name", "label") or f"分组 {len(sections) + 1}", "items": items})
    changes = []
    for change in rows(raw.get("changes"), 20):
        summary = first_text(change, "change", "title", "description") or display_value(change)
        reason = first_text(change, "reason", "rationale")
        if summary or reason:
            source = first_text(change, "source")
            changes.append({"change": summary or reason, "reason": reason if summary else "", "source": source if source in sources else ""})
    return {"title": title, "palette": palette, "accent": accent, "layout": layout, "sections": sections,
            "changes": changes, "original": content, "mode": "structured" if sections else "text"}


def readable_accent(accent, paper):
    def luminance(color):
        rgb = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        linear = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in rgb]
        return sum(channel * weight for channel, weight in zip(linear, (.2126, .7152, .0722)))
    dark, light = sorted((luminance(accent), luminance(paper)))
    return (light + .05) / (dark + .05) >= 4.5


CSS = """
*{box-sizing:border-box}html{scroll-padding-top:1rem}body{margin:0;background:var(--bg);color:var(--ink);
font:16px/1.65 system-ui,sans-serif;overflow-wrap:anywhere}main{max-width:67rem;margin:auto;padding:clamp(1rem,5vw,3.5rem)}
header{padding-bottom:1.2rem;border-bottom:1px solid var(--muted)}small{color:var(--muted);font-weight:600}
h1{font-size:clamp(1.8rem,5vw,3rem);line-height:1.16;margin:.5rem 0}h2{margin:0 0 .85rem;font-size:1.25rem}
nav{display:flex;flex-wrap:wrap;gap:.5rem;margin:1.25rem 0}nav a{display:inline-flex;align-items:center;min-height:44px;
padding:.3rem .9rem;background:var(--paper);color:var(--accent);border-radius:2rem;text-decoration:none;border:1px solid currentColor}
a:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
.board{display:grid;gap:1rem;align-items:start}.card{min-width:0;background:var(--paper);padding:1.1rem 1.2rem;
border-top:3px solid var(--accent);border-radius:.8rem}.card:target{outline:2px solid var(--accent)}
details+details{border-top:1px solid var(--bg)}summary{min-height:44px;padding:.65rem 0;cursor:pointer}
summary::marker{color:var(--accent)}.reading{font-weight:650;color:var(--accent);margin-inline-start:.8rem}
.tag{display:inline-block;padding:.02em .6em;border:1px solid currentColor;border-radius:1em;font-size:.9em}
.rail{height:.4rem;background:var(--bg);display:block;position:relative;margin:.4rem .2rem 0}
.rail i{display:block;height:100%;position:absolute;background:var(--accent)}
.rail.signed:after{content:"";position:absolute;width:2px;height:.75rem;left:50%;top:-.18rem;background:var(--muted)}
.original{margin:1.2rem 0;padding:.8rem 1rem;background:var(--paper);border-radius:.8rem}
.original pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}
details p{margin:0 0 1rem;color:var(--muted)}@media(min-width:48rem){.columns{grid-template-columns:repeat(2,minmax(0,1fr))}}
"""


def render_preview(design, scope_name):
    esc = html.escape
    theme = ":root{" + ";".join(f"--{k}:{v}" for k, v in zip(("bg", "paper", "ink", "muted", "accent"), (*PALETTES[design["palette"]][:4], design["accent"]))) + "}"
    links, cards = [], []
    for index, section in enumerate(design["sections"], 1):
        title = esc(section["title"])
        links.append(f'<a href="#section-{index}">{title}</a>')
        rows = []
        for item in section["items"]:
            kind = item.get("kind", "")
            rail = ""
            if kind in ("meter", "signed"):
                score = item["score"]
                start = min(50, 50 + score / 2) if kind == "signed" else 0
                width = abs(score) / 2 if kind == "signed" else score
                rail = f'<span class="rail {kind}" aria-hidden="true"><i style="left:{start:.3f}%;width:{width:.3f}%"></i></span>'
            reading = "reading tag" if kind == "tag" else "reading"
            summary = f'{esc(item["label"])}<span class="{reading}">{esc(item["value"])}</span>{rail}'
            rows.append(f'<details><summary>{summary}</summary><p>{esc(item["detail"])}</p></details>' if item["detail"] else f'<p>{summary}</p>')
        cards.append(f'<section id="section-{index}" class="card"><h2>{title}</h2>{"".join(rows)}</section>')
    nav = f'<nav aria-label="定位预览区块">{"".join(links)}</nav>' if links else ""
    open_text = "" if cards else " open"
    notes = '<ul>' + "".join(f'<li>{esc(change["change"])} {esc(change["reason"])}</li>' for change in design["changes"]) + '</ul>' if design["changes"] else ""
    return f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>{esc(design["title"])}</title><style>{theme}{CSS}</style></head><body><main>
<header><small>{esc(scope_name)} · 设计预览 · 示例数据</small><h1>{esc(design["title"])}</h1></header>
{nav}<div class="board {design["layout"]}">{"".join(cards)}</div>{notes}
<details class="original"{open_text}><summary>DeepSeek 设计原文</summary><pre>{esc(design["original"])}</pre></details>
</main></body></html>'''


def markdown_text(value):
    # Never treat the service's design prose as executable markup, links, or embeds.
    return re.sub(r'([\\`*_{}\[\]()<>#+.!|~&:-])', r'\\\1', value)


def design_report(design, scope_name, sources):
    lines = [f'# {markdown_text(design["title"])}', "", f"所选范围为{scope_name}。模型为 `{MODEL}`。",
             "用浏览器打开同目录的 preview.html，点击项目可展开查看。", ""]
    for change in design["changes"]:
        lines.extend([f'- **{markdown_text(change["change"])}**  ', f'  {markdown_text(change["reason"])}'])
        if change["source"]:
            lines.append(f'  对应文件 `{change["source"]}`')
        lines.append("")
    lines.extend(["本次提供给模型的公开文件节选：" + "、".join(f"`{name}`" for name in sources) + "。", "",
                  "## DeepSeek 设计原文", ""])
    # Indented code is literal CommonMark text, even for raw HTML and nested fences.
    lines.extend("    " + line for line in design["original"].splitlines())
    return "\n".join(lines) + "\n"


def main():
    scope = os.environ.get("UI_SCOPE") or "overview"
    brief = os.environ.get("UI_BRIEF", "").strip()
    if scope not in PAGES or len(brief) > 500:
        raise DesignError("请选择已支持的页面，需求限 500 字符。")
    key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if not key or not key.isascii() or any(not 33 <= ord(char) <= 126 for char in key):
        raise DesignError("请在 GitHub 仓库 Actions secrets 中配置有效的 DEEPSEEK_API_KEY。")
    temp = os.environ.get("RUNNER_TEMP")
    if not temp or not Path(temp).is_absolute():
        raise DesignError("没有临时产物目录。")
    dest = Path(temp).resolve() / "deepseek-ui-output"
    if dest.exists() or dest.is_symlink() or dest.is_relative_to(ROOT):
        raise DesignError("请在独立、空的运行器临时目录中创建设计。")
    sources = collect_sources(scope)
    inputs = json.dumps({"scope": PAGES[scope][0], "brief": brief, "suppliedSources": sources}, ensure_ascii=False)
    if key in inputs:
        raise DesignError("输入包含 API 凭据，已取消请求。")
    payload = {"model": MODEL, "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": inputs}],
               "response_format": {"type": "json_object"}, "thinking": {"type": "disabled"}, "max_tokens": 4500}
    content, truncated = request_design(key, payload)
    design = format_reply(content, sources, PAGES[scope][0])
    preview = render_preview(design, PAGES[scope][0])
    report = design_report(design, PAGES[scope][0], sources)
    dest.mkdir(mode=0o700)
    (dest / "preview.html").write_text(preview, encoding="utf-8")
    (dest / "design.md").write_text(report, encoding="utf-8")
    print("DeepSeek 设计产物已生成。mode=%s sections=%d changes=%d truncated=%s" %
          (design["mode"], len(design["sections"]), len(design["changes"]), str(truncated).lower()))


if __name__ == "__main__":
    try:
        main()
    except DesignError as error:
        sys.exit(str(error))
    except (OSError, http.client.HTTPException, ValueError, UnicodeError, RecursionError):
        sys.exit("调用、解析或写入失败；请检查服务连通性和输出格式。")
