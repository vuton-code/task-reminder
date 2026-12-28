import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
test.beforeEach(async({page})=>{await page.route('https://fixture.supabase.co/**',route=>route.abort());});
test('sign-in screen supports keyboard, mobile reflow and accessible semantics',async({page})=>{
 await page.goto('/');const login=page.getByRole('button',{name:'Continue with Google'});await expect(login).toBeVisible();
 await expect(page.getByRole('textbox')).toHaveCount(0);
 await expect(page.getByRole('link',{name:'Recover your Google account'})).toHaveAttribute('href','https://accounts.google.com/signin/recovery');
 expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
 await page.setViewportSize({width:375,height:812});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
 expect((await new AxeBuilder({page}).analyze()).violations).toEqual([]);
 if(test.info().project.name==='chromium') await page.screenshot({path:'../artifacts/pilot/signin-mobile.png'});
});
test('OAuth cancellation clears provider error text and allows retry',async({page})=>{
 await page.goto('/?error=access_denied&error_description=PRIVATE_PROVIDER_DETAIL');
 await expect(page.getByRole('alert')).toContainText('Sign-in could not be completed');
 expect(page.url()).not.toContain('error');await expect(page.getByText('PRIVATE_PROVIDER_DETAIL')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Continue with Google'})).toBeEnabled();
});
test('closed registration guides testers to sign in again',async({page})=>{
 await page.goto('/#error=access_denied&error_code=signup_disabled');
 await expect(page.getByRole('heading',{name:'Registration is closed'})).toBeFocused();
 await expect(page.getByText(/existing testers only/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Continue with Google'})).toBeEnabled();
 await expect(page.getByRole('button',{name:'Sign out'})).toHaveCount(0);
});
test('private invitation fragment is not included in network requests',async({page})=>{
 const token='q'.repeat(43);const urls:string[]=[];page.on('request',r=>urls.push(r.url()));
 await page.goto('/#/invite/'+token);await expect(page.getByRole('button',{name:'Continue with Google'})).toBeVisible();
 expect(urls.every(url=>!url.includes(token))).toBe(true);
});

test('Tab and reverse Tab follow the sign-in control order', async ({page,browserName}) => {
 // Windows Playwright WebKit skips native links even on a minimal button/link page.
 // Its launcher exposes no TabsToLinks preference; do not alter app tabindex to mask it.
 // Track real Safari full-keyboard-navigation validation in verification.md.
 test.skip(browserName === 'webkit' && process.platform === 'win32',
   'Windows WebKit native link tabbing is unavailable; real Safari Tab order remains a release check.');
 await page.goto('/');
 const login=page.getByRole('button',{name:'Continue with Google'});
 const recovery=page.getByRole('link',{name:'Recover your Google account'});
 await expect(login).toBeVisible();await login.focus();
 const alt=browserName==='webkit' && process.platform==='darwin';
 await page.keyboard.press(alt ? 'Alt+Tab' : 'Tab');await expect(recovery).toBeFocused();
 await page.keyboard.press(alt ? 'Alt+Shift+Tab' : 'Shift+Tab');await expect(login).toBeFocused();
});
test('recovery link supports keyboard activation', async ({page}) => {
 await page.route('https://accounts.google.com/signin/recovery', route =>
   route.fulfill({contentType:'text/html',body:'<title>Recovery test destination</title>'}));
 await page.goto('/');
 const recovery=page.getByRole('link',{name:'Recover your Google account'});
 await recovery.focus();await expect(recovery).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(page).toHaveURL('https://accounts.google.com/signin/recovery');
});

test('full account email wraps beneath the name and clears on sign-out',async({page})=>{
 const email='long-address-for-a-small-screen-and-narrow-header@example.test';
 await page.setViewportSize({width:320,height:720});
 await page.addInitScript(email=>{
   localStorage.setItem('sb-fixture-auth-token',JSON.stringify({
     access_token:'fixture',refresh_token:'fixture',expires_at:Math.floor(Date.now()/1000)+3600,
     user:{id:'fixture-id',email}
   }));
 },email);
 await page.route('https://fixture.supabase.co/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/bootstrap_profile')) return route.fulfill({json:{id:'fixture-id',display_name:'Sample Tester',timezone:'UTC'}});
   return route.fulfill({status:204});
 });
 await page.goto('/');
 const address=page.getByText(email,{exact:true});
 const name=page.getByText('Sample Tester',{exact:true});
 await expect(address).toBeVisible();
 expect((await address.boundingBox())!.y).toBeGreaterThan((await name.boundingBox())!.y);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 await page.getByRole('button',{name:'Sign out'}).click();
 await expect(address).toHaveCount(0);await expect(name).toHaveCount(0);
});
