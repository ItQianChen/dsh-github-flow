import type { IncomingMessage, ServerResponse } from 'node:http';
interface Peer {
    readonly principal: {
        readonly kind: string;
    };
    readonly signal: AbortSignal;
}
type Rejection = 401 | 403 | 503;
interface Connection {
    admit(request: IncomingMessage): {
        peer: Peer;
    } | {
        rejection: Rejection;
    };
}
export interface PanelRoute {
    kind: 'exact';
    path: `/api/github/${string}`;
    handler(req: IncomingMessage, res: ServerResponse): void | Promise<void>;
}
export declare function ownerRoute(route: PanelRoute, getConnection: () => Connection | undefined): {
    kind: "exact";
    path: `/api/github/${string}`;
    auth: 'required';
    handler(req: IncomingMessage, res: ServerResponse, peer?: Peer): void | Promise<void>;
};
export {};
