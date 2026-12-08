// Must be imported before "cesium": tells Cesium where its workers and assets are served (see vite.config.ts).
(window as unknown as { CESIUM_BASE_URL: string }).CESIUM_BASE_URL = `${import.meta.env.BASE_URL}cesium/`;
