import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
 testDir:'tests/browser', fullyParallel:true, reporter:'list',
 use:{baseURL:'http://127.0.0.1:5183',trace:'off'},
 webServer:{command:`"${process.execPath}" node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5183`,url:'http://127.0.0.1:5183',reuseExistingServer:false,
 env:{VITE_SUPABASE_URL:'https://fixture.supabase.co',VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture'}},
 projects:[{name:'chromium',use:{...devices['Desktop Chrome']}},{name:'firefox',use:{...devices['Desktop Firefox']}},{name:'webkit',use:{...devices['Desktop Safari']}}],
});
