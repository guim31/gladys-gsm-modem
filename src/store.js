// -----------------------------------------------------------------------------
// Small persistence under /data (the only writable path of the container):
// the sends of the last hour (the hourly limit survives a restart), the
// counters of the modem (SMS sent and received, calls) and the last events
// shown by the widget.
//
// Never a message text, never the PIN: numbers only appear masked.
// (Adapted from guim31/gladys-sms-gateway.)
// -----------------------------------------------------------------------------

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createLogger } from '@gladysassistant/integration-sdk';

const logger = createLogger({ name: 'gsm-store' });
const FILE_NAME = 'gsm-modem-state.json';

export class Store {
  constructor(directory = process.env.GSM_MODEM_DATA_DIR || '/data') {
    this.directory = directory;
    this.path = join(directory, FILE_NAME);
    this.pending = null;
    this.writing = null;
    // Whether the last write reached the disk.
    this.ok = true;
  }

  async load() {
    try {
      const data = JSON.parse(await readFile(this.path, 'utf8'));
      return data && typeof data === 'object' ? data : {};
    } catch (err) {
      if (err.code !== 'ENOENT') {
        logger.warn(`Cannot read ${this.path}: ${err.message}`);
      }
      return {};
    }
  }

  // Writes are coalesced and atomic (temporary file + rename): a crash never
  // leaves half a JSON file behind.
  save(data) {
    this.latest = data;
    if (!this.pending) {
      // Chained after the write in progress, if any: one writer at a time.
      this.pending = (this.writing ?? Promise.resolve()).then(async () => {
        const snapshot = this.latest;
        this.pending = null;
        try {
          await mkdir(this.directory, { recursive: true });
          const temporary = `${this.path}.tmp`;
          await writeFile(temporary, JSON.stringify(snapshot));
          await rename(temporary, this.path);
          this.ok = true;
        } catch (err) {
          this.ok = false;
          logger.warn(`Cannot write ${this.path}: ${err.message}`);
        }
      });
      this.writing = this.pending;
    }
    return this.pending;
  }

  /** Resolves once every write requested so far is done: true when on disk. */
  async flush() {
    await this.writing;
    return this.ok;
  }
}
