// Embedded dashboards use the manifest captured when the extension started.
// A directly opened dashboard reads the manifest next to its own installation.
export function useDashboardVersion(react, embedded, snapshotVersion) {
    const [version, setVersion] = react.useState('');
    react.useEffect(() => {
        if (embedded) {
            function onMessage(event) {
                if (event.source !== window.parent || event.origin !== window.location.origin) return;
                const data = event.data;
                if (data?.source === 'emotion-system-dashboard' && data.type === 'version' && typeof data.version === 'string') {
                    setVersion(data.version.trim());
                }
            }
            window.addEventListener('message', onMessage);
            return () => window.removeEventListener('message', onMessage);
        }

        const controller = new AbortController();
        async function loadVersion() {
            const response = await fetch(new URL('../manifest.json', window.location.href), { cache: 'no-store', signal: controller.signal });
            if (!response.ok) return;
            const manifest = await response.json();
            if (!controller.signal.aborted && typeof manifest?.version === 'string') setVersion(manifest.version.trim());
        }
        void loadVersion().catch(() => {});
        return () => controller.abort();
    }, [embedded]);
    return version || snapshotVersion || '';
}
