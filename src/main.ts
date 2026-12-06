import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { usePmBookStore } from './stores/pmbook';
import './style.css';

const app = createApp(App);
const pinia = createPinia();
app.use(pinia);
app.mount('#app');

if (import.meta.env.DEV && window.desktop) {
  window.__pmbookPrepareDevRestart = async (): Promise<boolean> => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    document.documentElement.inert = true;
    try {
      const saved = await usePmBookStore(pinia).flushPendingPersistence();
      if (!saved) document.documentElement.inert = false;
      return saved;
    } catch (error) {
      document.documentElement.inert = false;
      console.error('开发模式重启前保存失败：', error);
      return false;
    }
  };
}
