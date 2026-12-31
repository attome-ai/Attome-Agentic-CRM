import { expect, test } from '@playwright/test';
import { lookOver } from '../helpers/look-over';

/** What `lookOver` finds, and what it leaves alone, on pages made for it. */
const FAULTS: Record<string, { html: string; finds: string[] }> = {
  'codes in place of words': {
    html: `<p>Owner 01a29c90-7e3b-7950-b865-a91e8d943341</p><p>Stage closed_won</p><p>Due 2027-04-01T09:00</p><p>Total NaN</p>
      <code>closed_won</code><p hidden>closed_lost</p><a href="mailto:x">sara_ali@example.com</a>`,
    finds: ['an id: "Owner 01a29c90-7e3b-7950-b865-a91e8d943341"', 'a code name: "Stage closed_won"', 'a computer\'s date: "Due 2027-04-01T09:00"', 'a value nobody wrote: "Total NaN"'],
  },
  'a button off the screen': {
    html: `<button style="position: absolute; left: calc(100vw - 20px); width: 90px">Save</button>
      <div style="overflow-x: auto; width: 200px"><div style="width: 3000px; text-align: end"><button>Last column</button></div></div>`,
    finds: ['off the screen: button "Save"', 'the page scrolls sideways'],
  },
  'a label that is cut': {
    html: `<button style="width: 40px; overflow: hidden; white-space: nowrap">Record a payment</button>
      <button style="width: 40px; overflow: hidden; white-space: nowrap" title="Record a payment">Record a payment</button>`,
    finds: ['cut: button "Record a payment"'],
  },
  'one text over another': {
    html: `<div style="position: relative"><h1 style="margin: 0">Good morning</h1><p style="position: absolute; top: 12px; margin: 0">5 things need you today</p></div>
      <div style="width: 60px; overflow: hidden; white-space: nowrap">A long name that is cut off</div>`,
    finds: ['one text over another: "Good morning" and "5 things need you today"'],
  },
  'a button under something else': {
    html: `<div style="position: relative; width: 200px; height: 60px"><button style="width: 100%; height: 100%">Pay</button><div style="position: absolute; inset: 0; opacity: .5; background: red">Wait</div></div>
      <p style="height: 3000px"></p><button>Far down</button>`,
    finds: ['covered: button "Pay" by div "Wait"'],
  },
};

for (const [fault, { html, finds }] of Object.entries(FAULTS)) {
  test(`finds ${fault}`, async ({ page }) => {
    await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><body style="font: 16px sans-serif">${html}</body>`);
    expect((await page.evaluate(lookOver)).sort()).toEqual(finds.sort());
  });
}
