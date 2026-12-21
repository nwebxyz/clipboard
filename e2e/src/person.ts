import {
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from '@playwright/test';
import { randomUUID } from 'node:crypto';
import type { SourceFile } from './files';

/** How long an upload of the happy suite's files may take. */
const UPLOAD_WAIT = 60_000;

/**
 * One person: a browser context of their own, so a new anonymous device with
 * its own keys, and its page. Finds things the way a person does: by labels,
 * button names and the text on the cards.
 */
export class Person {
  constructor(
    readonly context: BrowserContext,
    readonly page: Page,
  ) {}

  /** Opens the home page, or the link `/#<hash>`. */
  async open(hash?: string): Promise<void> {
    await this.page.goto(hash === undefined ? '/' : `/#${hash}`);
    await expect(this.page.locator('.device.self .dn')).toBeVisible();
  }

  /** This device's name, as other people see it. */
  deviceName(): Promise<string> {
    return this.page.locator('.device.self .dn').innerText();
  }

  // ── Owner ──────────────────────────────────────────────────────────────

  /** The card of the clipboard this device started. */
  ownerCard(): Locator {
    return this.page.locator('details.clip').filter({
      has: this.page.locator('h2.sec', { hasText: /^Clipboard\s/ }),
    });
  }

  /** Starts a clipboard with `files` from the start area; its code. */
  async startWithFiles(files: readonly SourceFile[]): Promise<string> {
    await this.page
      .getByLabel('Choose files')
      .setInputFiles(files.map((f) => f.path));
    const code = this.ownerCard().locator('h2.sec .sid');
    await expect(code).toBeVisible();
    return code.innerText();
  }

  /** The ID of the clipboard this device started, as storage names it. */
  async clipboardId(): Promise<string> {
    const id = await this.ownerCard().getAttribute('data-clipboard');
    if (id === null) {
      throw new Error('The owner card has no clipboard ID');
    }
    return id;
  }

  /** Sends `text` to everyone in the clipboard this device started. */
  async sendText(text: string): Promise<void> {
    await this.ownerCard().getByTitle('Text', { exact: true }).click();
    const dialog = this.page.getByRole('dialog', { name: 'Send text' });
    await dialog.getByLabel('Text').fill(text);
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(dialog).toBeHidden();
  }

  /** Closes the clipboard this device started. */
  async closeClipboard(): Promise<void> {
    await this.ownerCard()
      .getByRole('button', { name: 'Close clipboard' })
      .click();
  }

  /** Adds `files` to the clipboard this device started ("Add more"). */
  async addFiles(files: readonly SourceFile[]): Promise<void> {
    await this.ownerCard()
      .getByLabel('Add files')
      .setInputFiles(files.map((f) => f.path));
  }

  /** Waits until each of `files` is uploaded: its row offers Delete. */
  async waitUploaded(files: readonly SourceFile[]): Promise<void> {
    for (const file of files) {
      await expect(
        this.itemRow(file.name).getByRole('button', { name: 'Delete' }),
      ).toBeVisible({ timeout: UPLOAD_WAIT });
    }
  }

  /** Waits until this device's `count` items are all uploaded. */
  async waitAllUploaded(count: number): Promise<void> {
    await expect(this.items()).toHaveCount(count);
    await expect(
      this.items().getByRole('button', { name: 'Delete' }),
    ).toHaveCount(count, { timeout: UPLOAD_WAIT });
  }

  /** The join requests waiting on the owner's card, or the one from `name`. */
  requestRow(name?: string): Locator {
    const rows = this.ownerCard().locator('.member.asking');
    return name === undefined
      ? rows
      : rows.filter({ hasText: `${name} asks to join` });
  }

  /** The check code on a join request. */
  requestCheckCode(name?: string): Promise<string> {
    return this.requestRow(name).locator('.check .sid').innerText();
  }

  async approve(name?: string): Promise<void> {
    await this.requestRow(name)
      .getByRole('button', { name: 'Approve' })
      .click();
  }

  async reject(name?: string): Promise<void> {
    await this.requestRow(name).getByRole('button', { name: 'Reject' }).click();
  }

  /** The rows under "In this clipboard": members and requests. */
  memberRows(): Locator {
    return this.ownerCard().locator('.mlist .member');
  }

  // ── Joiner ─────────────────────────────────────────────────────────────

  /** Types `code` under Receive and joins. */
  async joinByCode(code: string): Promise<void> {
    const field = this.page.getByLabel('Clipboard code');
    await field.fill(code);
    await expect(field).toHaveValue(code);
    await this.page.getByRole('button', { name: 'Join', exact: true }).click();
  }

  /** The check code on this device's waiting card, once it shows. */
  async waitingCheckCode(): Promise<string> {
    const code = this.page.locator('.check-big .sid');
    await expect(code).toBeVisible();
    return code.innerText();
  }

  // ── Items, for everyone ────────────────────────────────────────────────

  /** Every item row on this page's cards. */
  items(): Locator {
    return this.page.locator('li.item');
  }

  /** The item row named `name`. */
  itemRow(name: string): Locator {
    return this.items().filter({
      has: this.page.locator('.name').getByText(name, { exact: true }),
    });
  }

  /** Deletes the item named `name` (an own item, or the owner deleting). */
  async deleteItem(name: string): Promise<void> {
    await this.itemRow(name).getByRole('button', { name: 'Delete' }).click();
  }

  /**
   * Downloads the item named `name` (in memory: up to 100 MB) into the
   * running test's output folder; where it was saved.
   */
  async download(name: string): Promise<string> {
    const button = this.itemRow(name).getByRole('button', {
      name: 'Download',
      exact: true,
    });
    const [download] = await Promise.all([
      this.page.waitForEvent('download'),
      button.click(),
    ]);
    const path = test.info().outputPath('downloads', `${randomUUID()}-${name}`);
    await download.saveAs(path);
    return path;
  }
}
