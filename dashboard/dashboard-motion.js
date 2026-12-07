/**
 * Suspend GSAP only when the host closes the dashboard or the tab is hidden.
 * Pausing its root retains each scene's own playhead and paused state.
 */
export function bindDashboardMotion(gsap, browser = window) {
    const page = browser.document;
    const timeline = gsap.globalTimeline;
    let hostVisible = true;
    let pausedHere = false;
    const sleep = () => gsap.ticker.sleep();

    function sync() {
        if (!hostVisible || page.hidden) {
            if (!timeline.paused()) {
                timeline.pause();
                pausedHere = true;
                // GSAP's auto-sleep examines the running children, even under a
                // paused root. New tweens may also wake its clock while hidden.
                gsap.ticker.add(sleep, false, true);
                sleep();
            }
        } else if (pausedHere) {
            pausedHere = false;
            gsap.ticker.remove(sleep);
            gsap.ticker.wake();
            timeline.resume();
        }
    }

    function receive(event) {
        if (browser.parent === browser || event.source !== browser.parent || event.origin !== browser.location.origin) return;
        const message = event.data;
        if (message?.source !== 'emotion-system-dashboard' || message.type !== 'visibility' || typeof message.visible !== 'boolean') return;
        hostVisible = message.visible;
        sync();
    }

    page.addEventListener('visibilitychange', sync);
    browser.addEventListener('message', receive);
    sync();
}
