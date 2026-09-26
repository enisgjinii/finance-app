import { defineConfig } from 'vite'; import react from '@vitejs/plugin-react'; import { gatewayDev } from './plugins/gatewayDev';
export default defineConfig({plugins:[react(), gatewayDev()]});
