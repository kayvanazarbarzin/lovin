import { expect, type Locator } from '@playwright/test';

/** Clears first: text typed before hydration stays in the DOM, and React then ignores the same
 * text typed again (its value tracker sees no change). */
export async function enter(field: Locator, text: string) {
  await field.fill('');
  await field.fill(text);
}

/** The page can hydrate late and drops input given before; retry until `button` is enabled. */
export async function fillForm(fill: () => Promise<void>, button: Locator) {
  await expect(async () => {
    await fill();
    await expect(button).toBeEnabled({ timeout: 2_000 });
  }).toPass({ timeout: 120_000 });
}
