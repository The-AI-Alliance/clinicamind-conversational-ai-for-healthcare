export declare function handleIncomingCall(roomName: string): Promise<string>;
export declare function initiateOutboundCall(): Promise<{
    callId: string;
    roomName: string;
}>;
export declare function endCall(callId: string): Promise<void>;
export declare function getActiveCallCount(): number;
//# sourceMappingURL=agent-worker.d.ts.map