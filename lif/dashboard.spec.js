import { expect, test } from '@playwright/test';

test('a document saved in the LIF dashboard survives a reload', async ({ page }) => {
    test.setTimeout(120000);
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(process.env.LIF_URL || 'http://localhost:3000/');
    await page.locator('.myapps-tile[data-app-name="editor"]').click();
    await page.locator('.local-tools input').fill('Example.txt');
    await page.locator('.local-viewer textarea').fill('Saved with Puter on LIF');
    await page.locator('.local-tools button').click();
    await expect(page.locator('.local-tools [role="status"]')).toHaveText('Saved');
    await page.reload();
    await page.locator('.myapps-tile[data-app-name="files"]').click();
    await page.locator('.files-tab [data-folder="Documents"]').click();
    await page.locator('.files-tab .row[data-path="/local/Documents/Example.txt"]').dblclick();
    await expect(page.locator('.local-viewer textarea')).toHaveValue('Saved with Puter on LIF');
    expect(errors).toEqual([]);
});

test('the dashboard launches Contacts with persistent app storage', async ({ page, context }) => {
    test.setTimeout(120000);
    await page.goto(process.env.LIF_URL || 'http://localhost:3000/?apps=local');
    const opened = context.waitForEvent('page');
    await page.locator('.myapps-tile[data-app-name="contacts"]').click();
    const contacts = await opened;
    const { hostname } = new URL(page.url());
    const [name, ...suffix] = hostname.split('.');
    if ( suffix.length && !hostname.endsWith('localhost') && !/^\d+$/.test(suffix.at(-1)) ) {
        const host = [name + '--contacts', ...suffix].join('.');
        await expect(contacts).toHaveURL(url => url.hostname === host && !url.searchParams.has('app'));
    }
    await expect(contacts.locator('#app')).toContainText('Smart add', { timeout: 60000 });
    await contacts.evaluate(() => window.contacts.populateSampleData());
    await contacts.reload();
    await expect(contacts.locator('#app')).toContainText('Amelia Chen', { timeout: 30000 });
});
