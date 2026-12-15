export type AnyRow = Record<string, any>;
export type DB = {
  prepare(sql: string): {
    bind(...values: unknown[]): any;
    all<T = AnyRow>(): Promise<{ results: T[] }>;
    first<T = AnyRow>(): Promise<T | null>;
    run(): Promise<{ meta?: { changes?: number } }>;
  };
  batch<T = AnyRow>(stmts: any[]): Promise<Array<{ results?: T[] }>>;
};
