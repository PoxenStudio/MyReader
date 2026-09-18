import { invoke } from '@tauri-apps/api/core';
import { DatabaseService, DatabaseExecResult, DatabaseRow, DatabaseOpts } from '@/types/database';

export class HarmonyDatabaseService implements DatabaseService {
  private path: string;

  private constructor(path: string) {
    this.path = path;
  }

  static async open(path: string, opts?: DatabaseOpts): Promise<HarmonyDatabaseService> {
    const dbPath = await invoke<string>('ohos_db_open', {
      path,
      opts: opts
        ? { readonly: opts.readonly ?? false, fileMustExist: opts.fileMustExist ?? false }
        : undefined,
    });
    return new HarmonyDatabaseService(dbPath);
  }

  async execute(sql: string, params: unknown[] = []): Promise<DatabaseExecResult> {
    return await invoke<DatabaseExecResult>('ohos_db_execute', { db: this.path, sql, params });
  }

  async select<T extends DatabaseRow = DatabaseRow>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T[]> {
    return await invoke<T[]>('ohos_db_select', { db: this.path, sql, params });
  }

  async batch(statements: string[]): Promise<void> {
    await invoke('ohos_db_batch', { db: this.path, statements });
  }

  async close(): Promise<void> {
    await invoke('ohos_db_close', { db: this.path });
  }
}
