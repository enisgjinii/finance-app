import { defineConfig } from 'vite'; import react from '@vitejs/plugin-react'; import { gatewayDev } from './plugins/gatewayDev.ts';
export default defineConfig({plugins:[react(), gatewayDev()]});
