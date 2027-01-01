type MessageSender = {
  id?: string;
  url?: string;
  tab?: { id?: number; windowId?: number; cookieStoreId?: string };
};

type SearchPort = {
  name: string;
  sender?: MessageSender;
  onDisconnect: { addListener(fn: () => void): void };
  onMessage: { addListener(fn: (data: unknown) => void): void };
  postMessage(data: unknown): void;
  disconnect(): void;
};

declare const chrome: {
  runtime: {
    id: string;
    getURL(path: string): string;
    connect(options: { name: string }): SearchPort;
    onConnect: { addListener(fn: (port: SearchPort) => void): void };
    lastError?: { message?: string };
    onMessage: {
      addListener(
        fn: (
          message: unknown,
          sender: MessageSender,
          reply: (answer: unknown) => void,
        ) => boolean | void,
      ): void;
    };
  };
  action: {
    onClicked: { addListener(fn: (tab: { id?: number }) => void): void };
  };
  tabs: {
    sendMessage(id: number, message: unknown): Promise<unknown>;
    create(options: { url: string; active?: boolean; windowId?: number }): Promise<{ id?: number }>;
    get(id: number): Promise<{ status?: string; url?: string; pendingUrl?: string }>;
    remove(id: number): Promise<void>;
    onUpdated: {
      addListener(fn: (id: number, change: { status?: string }) => void): void;
      removeListener(fn: (id: number, change: { status?: string }) => void): void;
    };
    onRemoved: {
      addListener(fn: (id: number) => void): void;
      removeListener(fn: (id: number) => void): void;
    };
  };
  permissions: {
    contains(request: { origins: string[] }): Promise<boolean>;
    request(request: { origins: string[] }): Promise<boolean>;
  };
  scripting: {
    executeScript<T>(options: { target: { tabId: number }; func: (query: string) => T; args: [string] }):
      Promise<{ result?: T }[]>;
  };
  /** Present once the optional `cookies` permission is granted. */
  cookies?: {
    getAllCookieStores(): Promise<{ id: string; tabIds: number[] }[]>;
  };
};
declare module "*.css";
