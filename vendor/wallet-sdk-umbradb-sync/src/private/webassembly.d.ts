/**
 * The `WebAssembly` global as this folder uses it. The package compiles with Node's types only (no DOM library), and
 * `@types/node` 24 declares no `WebAssembly` namespace; the vendored kernel and IPIR+SP client name it. Node provides
 * the global at run time.
 */
declare namespace WebAssembly {
  type ImportExportKind = 'function' | 'global' | 'memory' | 'table' | 'tag';
  interface ModuleImportDescriptor {
    kind: ImportExportKind;
    module: string;
    name: string;
  }
  interface ModuleExportDescriptor {
    kind: ImportExportKind;
    name: string;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type ExportValue = any;
  type Exports = Record<string, ExportValue>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type ImportValue = any;
  type ModuleImports = Record<string, ImportValue>;
  type Imports = Record<string, ModuleImports>;
  class Module {
    constructor(bytes: ArrayBufferView | ArrayBuffer);
    static imports(module: Module): ModuleImportDescriptor[];
    static exports(module: Module): ModuleExportDescriptor[];
  }
  class Instance {
    constructor(module: Module, importObject?: Imports);
    readonly exports: Exports;
  }
  class Memory {
    constructor(descriptor: { initial: number; maximum?: number; shared?: boolean });
    readonly buffer: ArrayBuffer;
    grow(delta: number): number;
  }
  function compile(bytes: ArrayBufferView | ArrayBuffer): Promise<Module>;
  function instantiate(module: Module, importObject?: Imports): Promise<Instance>;
  function instantiate(
    bytes: ArrayBufferView | ArrayBuffer,
    importObject?: Imports,
  ): Promise<{ module: Module; instance: Instance }>;
}
