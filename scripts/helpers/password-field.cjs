const { expect } = require('@playwright/test');

async function checkPasswordField(page, selector, language = 'zh-CN') {
  const input = page.locator(selector);
  const toggle = input.locator('..').locator('.password-toggle');
  const previous = await input.inputValue();
  const fixture = 'Password visibility fixture 123!';
  await expect(input).toHaveAttribute('type', 'password');
  await expect(toggle).toHaveAttribute('type', 'button');
  await expect(toggle).toHaveAttribute('aria-controls', selector.slice(1));
  await expect(toggle).toHaveAttribute('aria-label', language === 'en' ? 'Show password' : '显示密码');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await input.fill(fixture);
  await input.evaluate(element => {
    element.focus(); element.setSelectionRange(3, 8);
    element.form.passwordTestSubmits = 0;
    element.form.passwordTestListener = event => { event.preventDefault(); element.form.passwordTestSubmits++; };
    element.form.addEventListener('submit', element.form.passwordTestListener, true);
  });
  await toggle.click();
  await expect(input).toHaveAttribute('type', 'text');
  await expect(input).toHaveValue(fixture);
  await expect(input).toBeFocused();
  expect(await input.evaluate(element => [element.selectionStart, element.selectionEnd])).toEqual([3, 8]);
  await expect(toggle).toHaveAttribute('aria-label', language === 'en' ? 'Hide password' : '隐藏密码');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.focus();
  await toggle.press('Space');
  await expect(input).toHaveAttribute('type', 'password');
  await toggle.press('Enter');
  await expect(input).toHaveAttribute('type', 'text');
  await expect(toggle).toBeFocused();
  await toggle.press('Space');
  await expect(input).toHaveAttribute('type', 'password');
  const result = await input.evaluate(element => {
    const toggle = element.parentElement.querySelector('.password-toggle');
    const bounds = element.getBoundingClientRect();
    const button = toggle.getBoundingClientRect();
    element.form.removeEventListener('submit', element.form.passwordTestListener, true);
    return { submits: element.form.passwordTestSubmits, fits: button.left >= bounds.left && button.right <= bounds.right && button.top >= bounds.top && button.bottom <= bounds.bottom, padding: parseFloat(getComputedStyle(element).paddingRight), width: button.width, value: element.name ? new FormData(element.form).get(element.name) : element.value };
  });
  expect(result.submits).toBe(0);
  expect(result.fits).toBe(true);
  expect(result.padding).toBeGreaterThan(result.width);
  expect(result.value).toBe(fixture);
  await input.fill(previous);
}

module.exports = { checkPasswordField };
