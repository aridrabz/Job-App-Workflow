#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = __dirname;
const PROFILE_DIR = path.join(ROOT, '.profile');
const OUTPUT_DIR = path.join(ROOT, 'output');
const CONFIG_PATH = path.join(ROOT, 'applicant.json');

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    throw new Error(`Missing config: ${CONFIG_PATH}. Copy applicant.example.json to applicant.json first.`);
  }
  return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

function loadStoredAnswer(name) {
  if (!name) return '';
  const answerPath = path.join(ROOT, 'answers', name);
  if (!fs.existsSync(answerPath)) return '';
  return fs.readFileSync(answerPath, 'utf8');
}

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

function rxEscape(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function yesNoText(answerYes) {
  return answerYes ? 'Yes' : 'No';
}

async function screenshot(page, name) {
  const file = path.join(OUTPUT_DIR, `${Date.now()}-${slug(name)}.png`);
  await page.screenshot({ path: file, fullPage: true }).catch(() => {});
  console.log(`screenshot: ${file}`);
}

async function visibleText(page) {
  return page.locator('body').innerText().catch(() => '');
}

async function waitForDom(page, ms = 1000) {
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForTimeout(ms);
}

async function firstVisibleLocator(page, selectors) {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.count().catch(() => 0)) return locator;
  }
  return null;
}

async function clickLocator(locator, timeout = 2500) {
  try {
    await locator.click({ timeout });
    return true;
  } catch (_) {
    try {
      await locator.evaluate((el) => el.click());
      return true;
    } catch (_) {
      return false;
    }
  }
}

async function fillLocator(locator, value) {
  try {
    await locator.click({ timeout: 1500 });
    await locator.fill(String(value));
    return true;
  } catch (_) {
    try {
      await locator.evaluate((el, nextValue) => {
        el.focus();
        el.value = nextValue;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, String(value));
      return true;
    } catch (_) {
      return false;
    }
  }
}

async function fillIfVisible(page, selectors, value) {
  if (value === undefined || value === null || value === '') return false;
  const locator = await firstVisibleLocator(page, selectors);
  if (!locator) return false;
  return fillLocator(locator, value);
}

async function clickIfVisible(page, selectors) {
  const locator = await firstVisibleLocator(page, selectors);
  if (!locator) return false;
  return clickLocator(locator);
}

async function setCheckbox(locator, desiredChecked = true) {
  try {
    const checked = await locator.isChecked();
    if (checked !== desiredChecked) {
      await locator.setChecked(desiredChecked, { timeout: 2500 });
    }
    return true;
  } catch (_) {
    try {
      await locator.evaluate((el, desired) => {
        if (el.checked !== desired) {
          el.click();
        }
      }, desiredChecked);
      return true;
    } catch (_) {
      return false;
    }
  }
}

async function uploadResume(page, resumePath) {
  if (!resumePath) return false;
  const fileInputs = page.locator('input[type="file"]');
  const count = await fileInputs.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    try {
      await fileInputs.nth(i).setInputFiles(resumePath);
      console.log('uploaded resume');
      return true;
    } catch (_) {}
  }
  return false;
}

async function fillBasics(page, cfg) {
  await fillIfVisible(page, ['#first_name', 'input[name="first_name"]', 'input[autocomplete="given-name"]'], cfg.firstName);
  await fillIfVisible(page, ['#last_name', 'input[name="last_name"]', 'input[autocomplete="family-name"]'], cfg.lastName);
  await fillIfVisible(page, ['#email', 'input[name="email"]', 'input[type="email"]', '#_systemfield_email'], cfg.email);
  await fillIfVisible(page, ['#phone', 'input[name="phone"]', 'input[type="tel"]'], cfg.phone);
  await fillIfVisible(page, ['#location', 'input[name="location"]', 'input[autocomplete="address-level2"]'], cfg.location || '');
  await fillIfVisible(page, ['#_systemfield_name', 'input[name="name"]'], `${cfg.firstName} ${cfg.lastName}`);

  if (cfg.pronunciation) {
    await fillIfVisible(page, ['#question_61089201', 'input[name*="pronunciation"]'], cfg.pronunciation);
  }
  if (cfg.linkedin) {
    await fillIfVisible(page, ['input[name*="linkedin"]', 'input[placeholder*="LinkedIn"]'], cfg.linkedin);
  }
  if (cfg.website) {
    await fillIfVisible(page, ['input[name*="website"]', 'input[placeholder*="Website"]'], cfg.website);
  }
}

async function detectQuestions(page) {
  const text = await visibleText(page);
  const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
  return lines.filter((line) => /visa|sponsor|sponsorship|right to work|work authorization|authorized to work|us person|privacy notice/i.test(line));
}

async function answerAshbyYesNoQuestion(page, labelText, answerYes) {
  const label = page.locator('label.ashby-application-form-question-title', { hasText: labelText }).first();
  if (!(await label.count().catch(() => 0))) return false;

  const field = label.locator('xpath=..');
  const button = field.getByRole('button', { name: yesNoText(answerYes), exact: true }).first();
  if (!(await button.count().catch(() => 0))) return false;

  try {
    await button.click({ timeout: 3000 });
    const checkbox = field.locator('input[type="checkbox"]').first();
    if (await checkbox.count().catch(() => 0)) {
      const checked = await checkbox.evaluate((el) => el.checked).catch(() => null);
      if (checked !== null) return checked === answerYes;
    }
    const active = await button.evaluate((el) => el.className.includes('_active_')).catch(() => false);
    return !!active;
  } catch (_) {
    return false;
  }
}

async function answerAshbyWorkAuth(page, cfg) {
  const currentAuthYes = !!cfg.workAuth?.ukRightToWorkNow && !cfg.workAuth?.requiresImmediateSponsorship;
  const ongoingSupportYes = !!cfg.workAuth?.requiresFutureSponsorship;

  const q1Text = 'Are you legally authorised to work in the country you wish to work in without the need for visa sponsorship?';
  const q2Text = 'Do you require ongoing employer support to maintain your right to work (e.g., visa renewals or work permit sponsorship)?';

  const q1 = await answerAshbyYesNoQuestion(page, q1Text, currentAuthYes);
  const q2 = await answerAshbyYesNoQuestion(page, q2Text, ongoingSupportYes);

  return { q1, q2, currentAuthYes, ongoingSupportYes };
}

async function fillAshbyLocation(page, cfg) {
  const locationField = page.locator('label[for="_systemfield_location"]').locator('xpath=..');
  const combo = locationField.locator('input[role="combobox"]').first();
  if (!(await combo.count().catch(() => 0))) return false;

  const desired = cfg.location || 'London, UK';
  const preferredLocation = cfg.preferredAshbyLocation || 'London, Greater London, England, United Kingdom';
  try {
    await combo.click({ timeout: 3000 });
    await combo.fill(desired);
    await page.waitForTimeout(1200);

    const options = page.locator('[role="listbox"] [role="option"]');
    const count = await options.count().catch(() => 0);
    if (count > 0) {
      const preferred = options.filter({ hasText: new RegExp(rxEscape(preferredLocation), 'i') }).first();
      if (await preferred.count().catch(() => 0)) {
        await preferred.click({ timeout: 3000 });
      } else {
        await options.first().click({ timeout: 3000 });
      }
    } else {
      await page.keyboard.press('ArrowDown').catch(() => {});
      await page.keyboard.press('Enter').catch(() => {});
    }

    await page.waitForTimeout(250);
    const finalValue = await combo.inputValue().catch(() => '');
    return !!finalValue && finalValue !== desired ? /london/i.test(finalValue) : !!finalValue;
  } catch (_) {
    return false;
  }
}

function workAuthPlan(cfg) {
  return {
    currentAuthYes: !!cfg.workAuth?.ukRightToWorkNow && !cfg.workAuth?.requiresImmediateSponsorship,
    futureSupportYes: !!cfg.workAuth?.requiresFutureSponsorship,
    usPersonYes: !!cfg.workAuth?.isUSPerson,
    privacyNoticeYes: !!cfg.defaults?.confirmPrivacyNotice
  };
}

function applicationPreferencePlan(cfg) {
  return {
    openToInPersonHybrid: cfg.applicationPreferences?.openToInPersonHybrid !== false,
    openToRelocation: cfg.applicationPreferences?.openToRelocation !== false,
    interviewedBefore: !!cfg.applicationPreferences?.interviewedBefore,
    acknowledgeAiPolicy: cfg.applicationPreferences?.acknowledgeAiPolicy !== false
  };
}

async function findFieldContainerByText(page, pattern) {
  const selectors = [
    '.application-question',
    '.question',
    '.field',
    '.field-wrapper',
    '.input-wrapper',
    '.form__field',
    '.form-field',
    'fieldset',
    '[data-testid*="question"]',
    '[data-qa*="question"]'
  ];

  for (const selector of selectors) {
    const locator = page.locator(selector).filter({ hasText: pattern }).first();
    if (await locator.count().catch(() => 0)) return locator;
  }

  const label = page.locator('label, legend, div, span, p').filter({ hasText: pattern }).first();
  if (await label.count().catch(() => 0)) {
    return label.locator('xpath=ancestor::*[self::div or self::fieldset][1]');
  }

  return null;
}

async function chooseComboboxOption(scope, desiredText, fallbackDirection = 'first') {
  const options = scope.locator('[role="option"], li, [data-option-index]');
  const count = await options.count().catch(() => 0);
  if (!count) return false;

  const preferred = desiredText
    ? options.filter({ hasText: new RegExp(rxEscape(desiredText), 'i') }).first()
    : null;

  if (preferred && await preferred.count().catch(() => 0)) {
    return clickLocator(preferred, 3000);
  }

  return clickLocator(fallbackDirection === 'last' ? options.nth(count - 1) : options.first(), 3000);
}

async function answerQuestionWithControls(container, answerYes) {
  const yes = yesNoText(answerYes);
  const no = yesNoText(!answerYes);

  const radio = container.locator(`input[type="radio"][value="${yes}" i], input[type="radio"][value="${answerYes}"], input[type="radio"][value="${answerYes ? '1' : '0'}"]`).first();
  if (await radio.count().catch(() => 0)) return setCheckbox(radio, true);

  const button = container.getByRole('button', { name: yes, exact: true }).first();
  if (await button.count().catch(() => 0)) return clickLocator(button, 3000);

  const buttonLoose = container.locator('button, [role="button"]').filter({ hasText: new RegExp(`^${rxEscape(yes)}$`, 'i') }).first();
  if (await buttonLoose.count().catch(() => 0)) return clickLocator(buttonLoose, 3000);

  const checkboxLabels = container.locator('label');
  const labelCount = await checkboxLabels.count().catch(() => 0);
  for (let i = 0; i < labelCount; i++) {
    const text = normalizeText(await checkboxLabels.nth(i).innerText().catch(() => ''));
    if (new RegExp(`^${rxEscape(yes)}$`, 'i').test(text)) {
      if (await clickLocator(checkboxLabels.nth(i), 2500)) return true;
    }
    if (new RegExp(`^${rxEscape(no)}$`, 'i').test(text)) {
      // intentionally ignore opposite option when looking for desired answer
    }
  }

  const combo = container.locator('input[role="combobox"], [role="combobox"] input, select').first();
  if (await combo.count().catch(() => 0)) {
    try {
      const tag = await combo.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
      if (tag === 'select') {
        await combo.selectOption({ label: yes }).catch(async () => {
          await combo.selectOption({ value: yes }).catch(async () => {
            await combo.selectOption({ index: answerYes ? 1 : 0 });
          });
        });
        const finalValue = await combo.inputValue().catch(() => '');
        return !!normalizeText(finalValue);
      }
      await combo.click({ timeout: 2500 }).catch(() => {});
      await combo.fill(yes).catch(() => {});
      await container.page().waitForTimeout(500);
      let selected = await chooseComboboxOption(container.page().locator('body'), yes, answerYes ? 'first' : 'last');
      if (!selected) {
        await combo.press('ArrowDown').catch(() => {});
        await combo.press('Enter').catch(() => {});
        await container.page().waitForTimeout(300);
      }
      const finalValue = await combo.inputValue().catch(() => '');
      return !!normalizeText(finalValue);
    } catch (_) {}
  }

  return false;
}

async function answerGreenhouseQuestion(page, pattern, answerYes) {
  const direct = await findGreenhouseInputByLabel(page, pattern);
  if (direct && await direct.count().catch(() => 0)) {
    const tag = await direct.evaluate((el) => el.tagName.toLowerCase()).catch(() => '');
    const role = await direct.getAttribute('role').catch(() => '');
    if (tag === 'select' || role === 'combobox') {
      const desired = yesNoText(answerYes);
      try {
        const inputId = await direct.getAttribute('id').catch(() => '');
        await direct.click({ timeout: 2500 });
        await direct.fill(desired).catch(() => {});
        await page.waitForTimeout(500);

        let option = null;
        if (inputId) {
          option = page.locator(`#react-select-${inputId}-option-0`).filter({ hasText: new RegExp(`^${rxEscape(desired)}$`, 'i') }).first();
          if (!(await option.count().catch(() => 0))) {
            option = page.locator(`#react-select-${inputId}-listbox [role="option"]`).filter({ hasText: new RegExp(`^${rxEscape(desired)}$`, 'i') }).first();
          }
        }
        if (!option || !(await option.count().catch(() => 0))) {
          option = page.locator('[role="option"], .select__option').filter({ hasText: new RegExp(`^${rxEscape(desired)}$`, 'i') }).first();
        }

        if (option && await option.count().catch(() => 0)) {
          await clickLocator(option, 3000);
        } else {
          await direct.press('ArrowDown').catch(() => {});
          await direct.press('Enter').catch(() => {});
          await page.waitForTimeout(300);
        }

        const stuck = await direct.evaluate((el) => {
          const inputId = el.getAttribute('id') || '';
          const placeholder = inputId ? document.getElementById(`react-select-${inputId}-placeholder`) : null;
          const control = el.closest('.select__control');
          const text = control ? (control.textContent || '') : '';
          return { value: el.value || '', placeholder: placeholder ? (placeholder.textContent || '') : '', text };
        }).catch(() => ({ value: '' }));

        if (normalizeText(stuck.value || stuck.text) && !/select\.\.\./i.test(stuck.placeholder || '')) return true;
      } catch (_) {}
    }
  }

  const container = await findFieldContainerByText(page, pattern);
  if (!container) return false;
  return answerQuestionWithControls(container, answerYes);
}

async function findGreenhouseInputByLabel(page, pattern) {
  const candidates = page.locator('input[role="combobox"], textarea, input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"])');
  const count = await candidates.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const locator = candidates.nth(i);
    const matched = await locator.evaluate((el, source) => {
      const pattern = new RegExp(source, 'i');
      const labelId = el.getAttribute('aria-labelledby');
      const labelText = labelId ? (document.getElementById(labelId)?.textContent || '') : '';
      const id = el.getAttribute('id') || '';
      const explicit = id ? (document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent || '') : '';
      const combined = [labelText, explicit, el.getAttribute('aria-label') || '', el.getAttribute('placeholder') || ''].join(' ');
      return pattern.test(combined);
    }, pattern.source).catch(() => false);
    if (matched) return locator;
  }
  return null;
}

async function fillGreenhouseTextQuestion(page, pattern, value) {
  if (!value) return false;
  const direct = await findGreenhouseInputByLabel(page, pattern);
  if (direct && await direct.count().catch(() => 0)) {
    return fillLocator(direct, value);
  }
  const container = await findFieldContainerByText(page, pattern);
  if (!container) return false;
  const input = container.locator('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]), textarea').first();
  if (!(await input.count().catch(() => 0))) return false;
  return fillLocator(input, value);
}

async function fillGreenhouseSelectQuestion(page, pattern, desiredValue, preferredOptionText) {
  if (!desiredValue && !preferredOptionText) return false;
  const direct = await findGreenhouseInputByLabel(page, pattern);
  const container = await findFieldContainerByText(page, pattern);

  const select = direct && await direct.evaluate((el) => el.tagName.toLowerCase()).catch(() => '') === 'select'
    ? direct
    : container?.locator('select').first();
  if (select && await select.count().catch(() => 0)) {
    try {
      if (preferredOptionText) {
        await select.selectOption({ label: preferredOptionText }).catch(() => {});
      }
      if (desiredValue) {
        await select.selectOption({ label: desiredValue }).catch(async () => {
          await select.selectOption({ value: desiredValue }).catch(() => {});
        });
      }
      return true;
    } catch (_) {}
  }

  const combo = direct || container?.locator('input[role="combobox"], [role="combobox"] input').first();
  if (!combo || !(await combo.count().catch(() => 0))) return false;

  try {
    const query = preferredOptionText || desiredValue;
    const inputId = await combo.getAttribute('id').catch(() => '');
    await combo.click({ timeout: 2500 });
    await combo.fill(query);
    await page.waitForTimeout(600);
    let selected = false;

    let optionByText = null;
    if (inputId) {
      optionByText = page.locator(`#react-select-${inputId}-listbox [role="option"]`).filter({ hasText: new RegExp(rxEscape(query), 'i') }).first();
      if (!(await optionByText.count().catch(() => 0))) {
        optionByText = page.locator(`#react-select-${inputId}-option-0`).filter({ hasText: new RegExp(rxEscape(query), 'i') }).first();
      }
    }
    if (!optionByText || !(await optionByText.count().catch(() => 0))) {
      optionByText = page.locator('[role="option"], .select__option').filter({ hasText: new RegExp(rxEscape(query), 'i') }).first();
    }
    if (optionByText && await optionByText.count().catch(() => 0)) {
      selected = await clickLocator(optionByText, 3000);
    }

    if (!selected) {
      await combo.press('ArrowDown').catch(() => {});
      await combo.press('Enter').catch(() => {});
      await page.waitForTimeout(300);
    }

    const stuck = await combo.evaluate((el) => {
      const inputId = el.getAttribute('id') || '';
      const placeholder = inputId ? document.getElementById(`react-select-${inputId}-placeholder`) : null;
      const control = el.closest('.select__control');
      const text = control ? (control.textContent || '') : '';
      return { value: el.value || '', placeholder: placeholder ? (placeholder.textContent || '') : '', text };
    }).catch(() => ({ value: '' }));

    return !!normalizeText(stuck.value || stuck.text) && !/select\.\.\./i.test(stuck.placeholder || '');
  } catch (_) {
    return false;
  }
}

async function fillGreenhouseLocation(page, cfg) {
  return fillGreenhouseTextQuestion(page, /location|city/i, cfg.location || 'London, UK');
}

async function fillGreenhouseCountry(page, cfg) {
  const countryValue = 'United Kingdom';
  const filled = (
    await fillGreenhouseSelectQuestion(page, /^country\*?$/i, countryValue, countryValue) ||
    await fillGreenhouseSelectQuestion(page, /country/i, countryValue, countryValue) ||
    await fillGreenhouseTextQuestion(page, /^country\*?$/i, countryValue) ||
    await fillGreenhouseTextQuestion(page, /country/i, countryValue)
  );

  const countryInput = page.locator('#country').first();
  if (await countryInput.count().catch(() => 0)) {
    const stuck = await countryInput.evaluate((el) => {
      const control = el.closest('.select__control');
      const hasSelected = !!control?.querySelector('.select__single-value, .select__multi-value');
      const controlText = (control?.textContent || '').trim();
      return hasSelected || !!controlText;
    }).catch(() => false);
    return filled || stuck;
  }

  return filled;
}

async function fillGreenhouseLinkedIn(page, cfg) {
  return fillGreenhouseTextQuestion(page, /linkedin/i, cfg.linkedin);
}

async function fillGreenhouseWebsite(page, cfg) {
  return fillGreenhouseTextQuestion(page, /website|portfolio|personal site/i, cfg.website);
}

async function fillGreenhouseSalaryExpectation(page, cfg) {
  const salary = cfg.salaryDefaults?.defaultGbp ? String(cfg.salaryDefaults.defaultGbp) : '85000';
  return fillGreenhouseTextQuestion(page, /salary expectations|salary expectation|expected salary|gross/i, salary);
}

async function fillGreenhousePronouns(page, cfg) {
  return fillGreenhouseTextQuestion(page, /pronouns/i, cfg.defaults?.pronouns || '');
}

async function fillGreenhouseStoredEssays(page, url) {
  const outputs = {};
  const urlText = String(url || '');

  if (/anthropic/i.test(urlText)) {
    const raw = loadStoredAnswer('anthropic-finance-strategy-emea-gtm.md');
    const whyAnthropic = raw.split('## Why Anthropic?')[1]?.split('## Notes')[0]?.trim() || '';
    if (whyAnthropic) {
      outputs.whyAnthropic = await fillGreenhouseTextQuestion(page, /why anthropic/i, whyAnthropic);
    }
  }

  return outputs;
}

async function answerGreenhouseWorkAuth(page, cfg) {
  const plan = workAuthPlan(cfg);
  const prefs = applicationPreferencePlan(cfg);
  const results = {};

  results.currentAuth = await answerGreenhouseQuestion(
    page,
    /legally authorized to work|authorised to work|eligible to work|right to work|work authorization|authorized to work/i,
    plan.currentAuthYes
  );

  results.futureSponsorship = await answerGreenhouseQuestion(
    page,
    /require (now or in the future )?(employment )?(visa )?sponsorship|future sponsorship|ongoing employer support|need sponsorship|do you require visa sponsorship/i,
    plan.futureSupportYes
  );

  results.immediateSponsorship = await answerGreenhouseQuestion(
    page,
    /require immediate sponsorship|need current sponsorship|need visa sponsorship to commence/i,
    !!cfg.workAuth?.requiresImmediateSponsorship
  );

  results.usPerson = await answerGreenhouseQuestion(
    page,
    /us person|u\.s\. person|citizen, national, or resident of the united states/i,
    plan.usPersonYes
  );

  results.privacyNotice = (
    await fillGreenhouseSelectQuestion(page, /your privacy at gocardless/i, 'I understand', 'I understand') ||
    await fillGreenhouseSelectQuestion(page, /privacy notice|privacy policy|data processing|applicant privacy|candidate data privacy notice|confirm that you have|keeping your data safe/i, "I've read it 👍", "I've read it 👍") ||
    await answerGreenhouseQuestion(
      page,
      /privacy notice|privacy policy|data processing|applicant privacy|candidate data privacy notice|confirm that you have|keeping your data safe/i,
      plan.privacyNoticeYes
    )
  );

  results.locatedInUk = await answerGreenhouseQuestion(
    page,
    /are you located in the uk/i,
    true
  );

  results.priorInterview = await answerGreenhouseQuestion(
    page,
    /have you ever interviewed .* before|interviewed at .* before/i,
    prefs.interviewedBefore
  );

  results.inPersonHybrid = await answerGreenhouseQuestion(
    page,
    /open to working in-person|open to work in-person|hybrid|office .*25%|office attendance|in one of our offices/i,
    prefs.openToInPersonHybrid
  );

  results.relocation = await answerGreenhouseQuestion(
    page,
    /open to relocation|willing to relocate|relocation for this role/i,
    prefs.openToRelocation
  );

  results.aiPolicy = await answerGreenhouseQuestion(
    page,
    /ai policy|ai use policy|application ai policy|acknowledge.*ai/i,
    prefs.acknowledgeAiPolicy
  );

  return { ...plan, ...prefs, ...results };
}

async function skipOptionalDemographics(page, cfg) {
  if (!cfg.defaults?.skipDemographicQuestions) return { skipped: false, details: [] };

  const details = [];
  const patterns = [
    /gender/i,
    /ethnicity|race/i,
    /disability/i,
    /veteran/i,
    /lgbtq|sexual orientation/i
  ];

  for (const pattern of patterns) {
    const container = await findFieldContainerByText(page, pattern);
    if (!container) continue;

    const skipped =
      await fillGreenhouseSelectQuestion(page, pattern, 'Prefer not to say', 'Prefer not to say') ||
      await fillGreenhouseSelectQuestion(page, pattern, 'I do not wish to answer', 'I do not wish to answer') ||
      await answerGreenhouseQuestion(page, pattern, false);

    if (skipped) details.push(String(pattern));
  }

  return { skipped: details.length > 0, details };
}

async function tryGreenhouseEntry(page) {
  await clickIfVisible(page, [
    'a:has-text("Apply for this job")',
    'button:has-text("Apply for this job")',
    'a:has-text("Apply Now")',
    'button:has-text("Apply Now")',
    'a:has-text("Apply")',
    'button:has-text("Apply")'
  ]);
  await waitForDom(page, 1000);
}

async function tryWorkdayEntry(page) {
  await clickIfVisible(page, [
    'button[data-automation-id="adventureButton"]',
    'a[data-automation-id="adventureButton"]',
    'button:has-text("Apply")',
    'a:has-text("Apply")'
  ]);
  await waitForDom(page, 1500);
}

async function inspectRequiredEmptyFields(page) {
  return page.locator('input[required], textarea[required], select[required]').evaluateAll((els) => {
    function clean(value) {
      return String(value || '').replace(/\s+/g, ' ').trim();
    }

    function labelFor(el) {
      const id = el.getAttribute('id');
      if (id) {
        const explicit = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (explicit) return clean(explicit.innerText || explicit.textContent || '');
      }

      const wrappingLabel = el.closest('label');
      if (wrappingLabel) return clean(wrappingLabel.innerText || wrappingLabel.textContent || '');

      const fieldset = el.closest('fieldset');
      const legend = fieldset?.querySelector('legend');
      if (legend) return clean(legend.innerText || legend.textContent || '');

      const container = el.closest('[data-qa], .application-question, .question, .field, .input-wrapper, .select, .radio, .checkbox, .multi-value-input, .attached]') || el.parentElement;
      if (container) {
        const nearbyLabel = container.querySelector('label, legend, h3, h4, p');
        if (nearbyLabel) return clean(nearbyLabel.innerText || nearbyLabel.textContent || '');
        return clean(container.innerText || container.textContent || '').slice(0, 200);
      }

      return '';
    }

    function isEmpty(el) {
      const tag = (el.tagName || '').toLowerCase();
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (['hidden', 'submit', 'button'].includes(type)) return false;
      if ((type === 'checkbox' || type === 'radio')) return !el.checked;
      if (tag === 'select') return !clean(el.value);
      if (type === 'file') return !(el.files && el.files.length);
      if (el.getAttribute('role') === 'combobox') {
        const control = el.closest('.select__control');
        const placeholder = el.id ? document.getElementById(`react-select-${el.id}-placeholder`) : null;
        const controlText = clean(control?.textContent || '');
        const placeholderText = clean(placeholder?.textContent || '');
        const hasSelectedValue = control?.querySelector('.select__single-value, .select__multi-value');
        if (hasSelectedValue) return false;
        if (controlText && !/select\.\.\./i.test(controlText) && controlText !== placeholderText) return false;
      }
      return !clean(el.value);
    }

    return els
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        type: (el.getAttribute('type') || '').toLowerCase(),
        value: el.value || '',
        name: el.getAttribute('name') || '',
        id: el.getAttribute('id') || '',
        placeholder: el.getAttribute('placeholder') || '',
        ariaLabel: el.getAttribute('aria-label') || '',
        label: labelFor(el)
      }))
      .filter((el, index) => isEmpty(els[index]))
      .map((el) => ({
        ...el,
        descriptor: clean(el.label || el.ariaLabel || el.placeholder || el.name || el.id || `${el.tag}:${el.type || 'unknown'}`)
      }));
  }).catch(() => []);
}

async function gatherSubmitWarnings(page) {
  const text = await visibleText(page);
  const warnings = [];

  if (/captcha|i am human|recaptcha/i.test(text)) warnings.push('captcha/human verification detected');

  const coverLetterRequired = await page.locator('input[type="file"][required][id*="cover" i], textarea[required][id*="cover" i], input[required][id*="cover" i], input[type="file"][aria-required="true"][id*="cover" i], textarea[aria-required="true"][id*="cover" i], input[aria-required="true"][id*="cover" i]').count().catch(() => 0);
  if (coverLetterRequired) warnings.push('cover letter may be required');

  if (/error/i.test(text) && /application/i.test(text)) warnings.push('page text includes application error wording');

  const requiredEmptyInputs = await inspectRequiredEmptyFields(page);
  if (requiredEmptyInputs.length) {
    if (/please fill|required/i.test(text)) warnings.push('page still shows required-field messaging');
    warnings.push(`required inputs still empty: ${requiredEmptyInputs.map((x) => x.descriptor).slice(0, 5).join(' | ')}`);
    console.log('unresolved required fields:', JSON.stringify(requiredEmptyInputs.slice(0, 12), null, 2));
  }

  return warnings;
}

async function maybeSubmitApplication(page) {
  const warnings = await gatherSubmitWarnings(page);
  if (warnings.length) {
    console.log(`submit skipped: ${warnings.join('; ')}`);
    return { attempted: false, submitted: false, warnings };
  }

  const submitButton = await firstVisibleLocator(page, [
    'button[type="submit"]',
    'input[type="submit"]',
    'button:has-text("Submit Application")',
    'button:has-text("Submit application")',
    'button:has-text("Submit")',
    'button:has-text("Send Application")'
  ]);

  if (!submitButton) {
    return { attempted: false, submitted: false, warnings: ['no submit button found'] };
  }

  const buttonText = normalizeText(await submitButton.innerText().catch(async () => await submitButton.getAttribute('value').catch(() => '')));
  if (!/submit|send/i.test(buttonText)) {
    return { attempted: false, submitted: false, warnings: [`submit-looking button not trusted: ${buttonText || 'unknown'}`] };
  }

  await clickLocator(submitButton, 4000);
  await page.waitForTimeout(2500);

  const postText = await visibleText(page);
  const submitted = /thank you|application submitted|we have received your application|thanks for applying/i.test(postText);
  const postWarnings = submitted ? [] : ['submit click happened but success confirmation not detected'];

  return { attempted: true, submitted, warnings: [...warnings, ...postWarnings] };
}

const platformHandlers = {
  async greenhouse(page, cfg) {
    await tryGreenhouseEntry(page);
    await fillBasics(page, cfg);
    const resumeUploaded = await uploadResume(page, cfg.resumePath);
    await waitForDom(page, 1500);

    const greenhouseDetails = {
      linkedInFilled: await fillGreenhouseLinkedIn(page, cfg),
      websiteFilled: await fillGreenhouseWebsite(page, cfg),
      locationFilled: await fillGreenhouseLocation(page, cfg),
      countryFilled: await fillGreenhouseCountry(page, cfg),
      pronounsFilled: await fillGreenhousePronouns(page, cfg)
    };

    const workAuthAnswers = await answerGreenhouseWorkAuth(page, cfg);
    const salaryExpectationFilled = await fillGreenhouseSalaryExpectation(page, cfg);
    const storedEssayAnswers = await fillGreenhouseStoredEssays(page, page.url());
    const demographicHandling = await skipOptionalDemographics(page, cfg);
    await waitForDom(page, 1200);

    return {
      platform: 'greenhouse',
      resumeUploaded,
      greenhouseDetails,
      workAuthAnswers,
      salaryExpectationFilled,
      storedEssayAnswers,
      demographicHandling,
      questions: await detectQuestions(page)
    };
  },

  async ashby(page, cfg) {
    await clickIfVisible(page, ['button:has-text("Apply")', 'a:has-text("Apply")']);
    await waitForDom(page, 1500);

    const resumeUploaded = await uploadResume(page, cfg.resumePath);
    await page.waitForTimeout(2500);
    await fillBasics(page, cfg);
    const locationFilled = await fillAshbyLocation(page, cfg);
    const workAuthAnswers = await answerAshbyWorkAuth(page, cfg);
    await waitForDom(page, 800);

    return {
      platform: 'ashby',
      resumeUploaded,
      locationFilled,
      workAuthAnswers,
      questions: await detectQuestions(page)
    };
  },

  async workday(page, cfg) {
    await tryWorkdayEntry(page);
    await fillBasics(page, cfg);
    const resumeUploaded = await uploadResume(page, cfg.resumePath);
    await waitForDom(page, 1500);
    return {
      platform: 'workday',
      resumeUploaded,
      questions: await detectQuestions(page)
    };
  },

  async unknown(page, cfg) {
    await fillBasics(page, cfg);
    const resumeUploaded = await uploadResume(page, cfg.resumePath);
    await waitForDom(page, 1000);
    return {
      platform: 'unknown',
      resumeUploaded,
      questions: await detectQuestions(page)
    };
  }
};

function detectPlatform(hostname) {
  if (/greenhouse/i.test(hostname)) return 'greenhouse';
  if (/ashbyhq/i.test(hostname)) return 'ashby';
  if (/workdayjobs/i.test(hostname) || /myworkdayjobs/i.test(hostname)) return 'workday';
  return 'unknown';
}

async function openContext(headless) {
  try {
    return await chromium.launchPersistentContext(PROFILE_DIR, {
      headless,
      viewport: { width: 1440, height: 960 },
      args: ['--window-size=1440,960']
    });
  } catch (error) {
    console.log('persistent profile unavailable, falling back to fresh browser');
    const browser = await chromium.launch({ headless, args: ['--window-size=1440,960'] });
    return browser.newContext({ viewport: { width: 1440, height: 960 } });
  }
}

async function main() {
  const url = process.argv[2];
  const submit = process.argv.includes('--submit');
  if (!url) throw new Error('Usage: node job_apply/apply.js "<job-url>" [--submit]');

  const cfg = loadConfig();
  const headless = process.env.HEADLESS === '1';
  const context = await openContext(headless);
  const page = context.pages()[0] || (await context.newPage());

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await waitForDom(page, 2500);

  const platform = detectPlatform(new URL(page.url()).hostname);
  const handler = platformHandlers[platform] || platformHandlers.unknown;
  const result = await handler(page, cfg);

  let submitResult = { attempted: false, submitted: false, warnings: [] };
  if (submit) {
    submitResult = await maybeSubmitApplication(page);
  } else {
    console.log('submit mode not requested; browser left at filled review state');
  }

  await screenshot(page, `${result.platform}-${submit ? 'after-submit-check' : 'after-fill'}`);
  console.log(JSON.stringify({
    url: page.url(),
    platform: result.platform,
    resumeUploaded: result.resumeUploaded || false,
    questions: result.questions,
    locationFilled: result.locationFilled || result.greenhouseDetails?.locationFilled || null,
    greenhouseDetails: result.greenhouseDetails || null,
    workAuthAnswers: result.workAuthAnswers || null,
    salaryExpectationFilled: result.salaryExpectationFilled || false,
    storedEssayAnswers: result.storedEssayAnswers || null,
    demographicHandling: result.demographicHandling || null,
    submitResult
  }, null, 2));

  if (headless) {
    await context.close().catch(() => {});
    console.log('Headless run complete.');
  } else {
    console.log('Browser left open for review.');
  }
}

main().catch((err) => {
  console.error(err.stack || String(err));
  process.exit(1);
});
