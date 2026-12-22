import { contextBridge, ipcRenderer } from "electron";

const api = {
  appInfo: () => ipcRenderer.invoke("app:info"),
  logClientError: (level: string, message: string, detail?: string) => ipcRenderer.invoke("app:log", { level, message, detail }),
  onCommand: (listener: (command: string) => void) => {
    const wrapped = (_event: any, command: string) => listener(command);
    ipcRenderer.on("app:command", wrapped);
    return () => ipcRenderer.removeListener("app:command", wrapped);
  },
  windowAction: (action: string) => ipcRenderer.invoke("window:action", { action }),
  newWindow: () => ipcRenderer.invoke("app:newWindow"),
  gitRun: (action: string, value?: string) => ipcRenderer.invoke("git:run", { action, value }),
  runScript: (kind: "file" | "tests", filePath?: string) => ipcRenderer.invoke("run:script", { kind, path: filePath }),
  auth: {
    session: () => ipcRenderer.invoke("auth:session"),
    login: (username: string, password: string) => ipcRenderer.invoke("auth:login", { username, password }),
    apiKeyLogin: (apiKey: string) => ipcRenderer.invoke("auth:apiKeyLogin", { apiKey }),
    setApiKey: (apiKey: string) => ipcRenderer.invoke("auth:setApiKey", { apiKey }),
    onChange: (listener: (session: any) => void) => {
      const wrapped = (_event: any, session: any) => listener(session);
      ipcRenderer.on("auth:changed", wrapped);
      return () => ipcRenderer.removeListener("auth:changed", wrapped);
    },
    logout: () => ipcRenderer.invoke("auth:logout"),
  },
  account: {
    summary: () => ipcRenderer.invoke("account:summary"),
  },
  keys: {
    list: () => ipcRenderer.invoke("keys:list"),
    create: (payload: any) => ipcRenderer.invoke("keys:create", payload),
    connect: (id: number) => ipcRenderer.invoke("keys:connect", { id }),
  },
  models: {
    list: () => ipcRenderer.invoke("models:list"),
    catalog: () => ipcRenderer.invoke("catalog:list"),
  },
  chat: {
    start: (payload: any) => ipcRenderer.invoke("chat:start", payload),
    abort: (requestId: string) => ipcRenderer.invoke("chat:abort", { requestId }),
    respondApproval: (approvalId: string, allow: boolean) => ipcRenderer.invoke("chat:approval", { approvalId, allow }),
    forget: (chatId?: string, all = false) => ipcRenderer.invoke("chat:forget", { chatId, all }),
    onEvent: (listener: (event: any) => void) => {
      const wrapped = (_event: any, payload: any) => listener(payload);
      ipcRenderer.on("chat:event", wrapped);
      return () => ipcRenderer.removeListener("chat:event", wrapped);
    },
  },
  project: {
    start: () => ipcRenderer.invoke("project:start"),
    status: () => ipcRenderer.invoke("project:status"),
    stop: () => ipcRenderer.invoke("project:stop"),
    onEvent: (listener: (event: any) => void) => {
      const wrapped = (_event: any, payload: any) => listener(payload);
      ipcRenderer.on("project:event", wrapped);
      return () => ipcRenderer.removeListener("project:event", wrapped);
    },
  },
  preview: {
    open: (url: string) => ipcRenderer.invoke("preview:open", { url }),
    close: () => ipcRenderer.invoke("preview:close"),
  },
  workspace: {
    onFileChanged: (listener: (payload: { path: string }) => void) => {
      const wrapped = (_event: any, payload: any) => listener(payload);
      ipcRenderer.on("workspace:fileChanged", wrapped);
      return () => ipcRenderer.removeListener("workspace:fileChanged", wrapped);
    },
    current: () => ipcRenderer.invoke("workspace:current"),
    open: () => ipcRenderer.invoke("workspace:open"),
    set: (root: string) => ipcRenderer.invoke("workspace:set", { path: root }),
    addRoot: () => ipcRenderer.invoke("workspace:addRoot"),
    removeRoot: (root: string) => ipcRenderer.invoke("workspace:removeRoot", { path: root }),
    renameRoot: (root: string, name: string) => ipcRenderer.invoke("workspace:renameRoot", { path: root, name }),
    clear: () => ipcRenderer.invoke("workspace:clear"),
    openFromFile: () => ipcRenderer.invoke("workspace:openFromFile"),
    saveWorkspace: (saveAs = false, filePath?: string) => ipcRenderer.invoke("workspace:saveWorkspace", { saveAs, path: filePath }),
    pickFile: () => ipcRenderer.invoke("workspace:pickFile"),
    list: (dir: string) => ipcRenderer.invoke("workspace:list", { dir }),
    read: (filePath: string) => ipcRenderer.invoke("workspace:read", { path: filePath }),
    write: (filePath: string, content: string) => ipcRenderer.invoke("workspace:write", { path: filePath, content }),
    create: (dir: string, name: string, type: "file" | "directory") => ipcRenderer.invoke("workspace:create", { dir, name, type }),
    search: (query: string) => ipcRenderer.invoke("workspace:search", { query }),
    rename: (filePath: string, name: string) => ipcRenderer.invoke("workspace:rename", { path: filePath, name }),
    remove: (filePath: string) => ipcRenderer.invoke("workspace:delete", { path: filePath }),
  },
  git: {
    status: () => ipcRenderer.invoke("git:status"),
    diff: (filePath?: string, staged = false) => ipcRenderer.invoke("git:diff", { path: filePath, staged }),
    commit: (message: string) => ipcRenderer.invoke("git:commit", { message }),
  },
  terminal: {
    create: (cols: number, rows: number, cwd?: string) => ipcRenderer.invoke("terminal:create", { cols, rows, cwd }),
    input: (id: string, data: string) => ipcRenderer.invoke("terminal:input", { id, data }),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.invoke("terminal:resize", { id, cols, rows }),
    dispose: (id: string) => ipcRenderer.invoke("terminal:dispose", { id }),
    onData: (listener: (payload: { id: string; data: string }) => void) => {
      const wrapped = (_event: any, payload: any) => listener(payload);
      ipcRenderer.on("terminal:data", wrapped);
      return () => ipcRenderer.removeListener("terminal:data", wrapped);
    },
    onExit: (listener: (payload: { id: string }) => void) => {
      const wrapped = (_event: any, payload: any) => listener(payload);
      ipcRenderer.on("terminal:exit", wrapped);
      return () => ipcRenderer.removeListener("terminal:exit", wrapped);
    },
  },
  shell: {
    openExternal: (url: string) => ipcRenderer.invoke("shell:openExternal", { url }),
    copyText: (text: string) => ipcRenderer.invoke("app:copyText", { text }),
    showItem: (itemPath: string) => ipcRenderer.invoke("shell:showItem", { path: itemPath }),
  },
};

contextBridge.exposeInMainWorld("bf16", api);

export type Bf16Api = typeof api;
