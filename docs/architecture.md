# Architecture Overview

## System Architecture

```mermaid
flowchart TB
    subgraph external["External Services"]
        Caller["Caller<br/>(Phone)"]
        Twilio["Twilio<br/>PSTN Gateway"]
    end

    subgraph ec2["AWS EC2 Instance"]
        subgraph docker["Docker Services"]
            LiveKit["LiveKit Server<br/>WebRTC :7880"]
            SIPBridge["LiveKit SIP<br/>Bridge :5060"]
            Egress["LiveKit Egress<br/>Recording :8080"]
            Redis["Redis<br/>State :6379"]
            MongoDB["MongoDB<br/>History :27017"]
            MinIO["MinIO<br/>Storage :9000"]
        end

        subgraph pm2["PM2 Process"]
            Agent["Voice Agent<br/>Luna :8081"]
        end
    end

    subgraph ai["AI Services"]
        Deepgram["Deepgram<br/>Nova-3 Medical STT"]
        Groq["Groq<br/>Llama 3.3 70B LLM"]
        Cartesia["Cartesia<br/>Sonic TTS"]
    end

    subgraph local["Local/Dashboard"]
        Backend["Backend Server<br/>GraphQL :9090"]
        Dashboard["Voice Dashboard<br/>React :3003"]
    end

    Caller <-->|PSTN| Twilio
    Twilio <-->|SIP/RTP| SIPBridge
    SIPBridge <--> LiveKit
    LiveKit <--> Agent
    Agent <--> Deepgram
    Agent <--> Groq
    Agent <--> Cartesia
    Agent --> Redis
    Agent --> MongoDB
    LiveKit --> Egress
    Egress --> MinIO
    Backend --> Redis
    Backend --> MongoDB
    Dashboard --> Backend
    Dashboard -.->|Listen-In| LiveKit
```

---

## Data Flow

### Call Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Ringing: Incoming Call
    Ringing --> Connected: SIP 200 OK
    Connected --> Greeting: Agent Joins
    Greeting --> Listening: Agent Speaks
    Listening --> Processing: User Speaks
    Processing --> Speaking: LLM Response
    Speaking --> Listening: Response Complete
    Speaking --> Interrupted: User Interrupts
    Interrupted --> Processing: New Input
    Listening --> Farewell: Goodbye Detected
    Farewell --> Ended: Disconnect
    Ended --> Persisted: Save to MongoDB
    Persisted --> [*]
```

### Real-time Data Flow

```mermaid
flowchart LR
    subgraph agent["Voice Agent"]
        Audio["Audio Input"]
        STT["Deepgram STT"]
        LLM["Groq LLM"]
        TTS["Cartesia TTS"]
        Output["Audio Output"]
    end

    subgraph state["State Management"]
        Redis["Redis"]
        Conversation["Conversation<br/>History"]
    end

    subgraph persistence["Persistence"]
        MongoDB["MongoDB"]
        MinIO["MinIO"]
    end

    Audio --> STT
    STT --> LLM
    STT --> Conversation
    LLM --> TTS
    LLM --> Conversation
    TTS --> Output
    Conversation --> Redis
    Redis -.->|Call End| MongoDB
    Output -.->|Egress| MinIO
```

---

## EC2 Deployment Architecture

```mermaid
flowchart TB
    subgraph internet["Internet"]
        Twilio["Twilio SIP Trunk"]
        User["Dashboard User"]
    end

    subgraph ec2["EC2 t3.small (54.198.5.168)"]
        subgraph ports["Exposed Ports"]
            P5060["SIP :5060"]
            P7880["LiveKit :7880"]
            P6379["Redis :6379"]
            P27017["MongoDB :27017"]
            P9000["MinIO :9000"]
        end

        subgraph containers["Docker Containers"]
            LK["livekit<br/>WebRTC Server"]
            SIP["livekit-sip<br/>SIP Bridge"]
            EG["livekit-egress<br/>Recording"]
            RD["redis<br/>State Store"]
            MG["mongodb<br/>Call History"]
            MN["minio<br/>Object Storage"]
        end

        subgraph process["PM2 Process"]
            AG["livekit-agent<br/>Voice Agent"]
        end
    end

    Twilio <-->|SIP/RTP| P5060
    P5060 --> SIP
    SIP <--> LK
    LK <--> AG
    AG --> RD
    AG --> MG
    LK --> EG
    EG --> MN
    User -->|WebSocket| P7880
    P7880 --> LK
```

---

## Voice Pipeline

### Audio Processing Chain

```mermaid
flowchart LR
    subgraph input["Input Pipeline"]
        RTP["RTP Audio<br/>(μ-law 8kHz)"]
        Krisp["Krisp NC<br/>Noise Cancellation"]
        VAD["Silero VAD<br/>Voice Detection"]
        Buffer["Audio Buffer<br/>Chunking"]
    end

    subgraph stt["Speech-to-Text"]
        DG["Deepgram<br/>Nova-3 Medical"]
        Interim["Interim<br/>Results"]
        Final["Final<br/>Transcript"]
    end

    subgraph llm["Language Model"]
        Context["Conversation<br/>Context"]
        Groq["Groq<br/>Llama 3.3 70B"]
        Response["Response<br/>Generation"]
    end

    subgraph tts["Text-to-Speech"]
        Cartesia["Cartesia<br/>Sonic"]
        Stream["Audio<br/>Streaming"]
    end

    subgraph output["Output Pipeline"]
        Sync["Lip Sync<br/>Timing"]
        RTPOut["RTP Audio<br/>Output"]
    end

    RTP --> Krisp --> VAD --> Buffer --> DG
    DG --> Interim --> Final --> Context
    Context --> Groq --> Response --> Cartesia
    Cartesia --> Stream --> Sync --> RTPOut
```

### Latency Budget

```mermaid
gantt
    title End-to-End Latency (~450ms)
    dateFormat X
    axisFormat %L ms

    section Input
    Audio Capture     :0, 30
    Krisp NC         :30, 50

    section STT
    Network to DG    :50, 75
    Deepgram STT     :75, 150

    section LLM
    Network to Groq  :150, 170
    Groq TTFB        :170, 350

    section TTS
    Cartesia TTFB    :350, 420

    section Output
    Buffer + Network :420, 450
```

---

## Dashboard Architecture

### Component Structure

```mermaid
flowchart TB
    subgraph dashboard["Voice Dashboard (React)"]
        subgraph pages["Pages"]
            Live["Live Dashboard"]
            History["Call History"]
            Detail["Call Detail"]
        end

        subgraph components["Components"]
            ActiveCalls["ActiveCallsList"]
            CallCard["ActiveCallCard"]
            ListenIn["ListenInPanel"]
            Transcript["CallTranscript"]
            Stats["StatsCards"]
        end

        subgraph hooks["Hooks"]
            useActiveCalls["useActiveCalls<br/>(polling)"]
            useCallHistory["useCallHistory<br/>(pagination)"]
            useLiveKit["useLiveKit<br/>(WebRTC)"]
        end
    end

    subgraph backend["Backend Server"]
        Apollo["Apollo GraphQL<br/>:9090/graphql"]
    end

    subgraph data["Data Sources"]
        Redis["Redis<br/>(Active Calls)"]
        MongoDB["MongoDB<br/>(History)"]
        LK["LiveKit<br/>(Audio)"]
    end

    Live --> ActiveCalls --> useActiveCalls --> Apollo --> Redis
    Live --> Stats --> Apollo --> MongoDB
    History --> useCallHistory --> Apollo --> MongoDB
    ListenIn --> useLiveKit --> LK
```

### GraphQL Schema

```mermaid
erDiagram
    ActiveCall {
        string id
        string callId
        string callerPhone
        string patientName
        string agentName
        string state
        int duration
        ConversationTurn[] conversationHistory
    }

    HistoricalCall {
        string id
        string callId
        string callerPhone
        string outcome
        int duration
        datetime startTime
        datetime endTime
        TranscriptEntry[] transcript
        CallMetrics metrics
    }

    ConversationTurn {
        string role
        string content
        datetime timestamp
    }

    TranscriptEntry {
        string id
        int timestamp
        string speaker
        string text
    }

    CallMetrics {
        int totalTokens
        float avgLLMLatency
        float avgTTSLatency
        int turnCount
    }

    ActiveCall ||--o{ ConversationTurn : has
    HistoricalCall ||--o{ TranscriptEntry : has
    HistoricalCall ||--|| CallMetrics : has
```

---

## Recording & Persistence

### Call Recording Flow

```mermaid
sequenceDiagram
    participant A as Agent
    participant L as LiveKit
    participant E as Egress
    participant M as MinIO
    participant DB as MongoDB

    A->>L: Join Room
    A->>E: Start Recording
    E-->>A: Egress ID

    loop During Call
        L->>E: Audio/Video Tracks
        E->>E: Encode (OGG)
    end

    A->>E: Stop Recording
    E->>M: Upload Recording
    E-->>A: File Path
    A->>DB: Save Call Record
    Note over DB: callId, transcript,<br/>audioUrl, duration
```

### Data Persistence

```mermaid
flowchart TB
    subgraph runtime["During Call (Redis)"]
        CallState["Call State<br/>- status<br/>- roomName<br/>- phoneNumber"]
        ConvHistory["Conversation History<br/>- role<br/>- content<br/>- timestamp"]
    end

    subgraph persist["After Call (MongoDB)"]
        CallRecord["Call Record<br/>- callId<br/>- duration<br/>- outcome"]
        Transcript["Transcript<br/>- speaker<br/>- text<br/>- timestamp"]
        Metrics["Metrics<br/>- tokens<br/>- latency<br/>- turns"]
    end

    subgraph storage["Object Storage (MinIO)"]
        Audio["Audio Recording<br/>recordings/{callId}.ogg"]
        TranscriptFile["Transcript JSON<br/>transcripts/{callId}.json"]
    end

    CallState --> CallRecord
    ConvHistory --> Transcript
    ConvHistory --> TranscriptFile
    runtime -.->|Call End| persist
    runtime -.->|Call End| storage
```

---

## Network Architecture

### Port Configuration

| Service | Port | Protocol | Access | Purpose |
|---------|------|----------|--------|---------|
| LiveKit SIP | 5060 | TCP/UDP | Twilio IPs | SIP signaling |
| LiveKit RTP | 10000-20000 | UDP | Any | RTP media |
| LiveKit Server | 7880 | TCP | Public | WebRTC + API |
| Redis | 6379 | TCP | VPC | State management |
| MongoDB | 27017 | TCP | VPC | Call history |
| MinIO | 9000 | TCP | VPC | Object storage |
| MinIO Console | 9001 | TCP | Internal | Admin UI |
| Agent | 8081 | TCP | Internal | Agent health |

### Security Groups

```mermaid
flowchart TB
    subgraph sg["Security Group Rules"]
        subgraph inbound["Inbound"]
            SIP["5060 TCP/UDP<br/>Twilio IPs"]
            RTP["10000-20000 UDP<br/>0.0.0.0/0"]
            WS["7880 TCP<br/>0.0.0.0/0"]
            SSH["22 TCP<br/>Your IP"]
            DB["6379,27017,9000 TCP<br/>Your IP"]
        end

        subgraph outbound["Outbound"]
            All["All Traffic<br/>0.0.0.0/0"]
        end
    end
```

---

## Scaling Considerations

### Horizontal Scaling

```mermaid
flowchart TB
    subgraph lb["Load Balancer"]
        NLB["Network LB"]
    end

    subgraph livekit["LiveKit Cluster"]
        LK1["LiveKit 1"]
        LK2["LiveKit 2"]
        LK3["LiveKit N"]
    end

    subgraph agents["Agent Workers"]
        A1["Agent 1"]
        A2["Agent 2"]
        A3["Agent N"]
    end

    subgraph data["Shared State"]
        Redis["Redis Cluster"]
        Mongo["MongoDB Replica"]
    end

    NLB --> LK1 & LK2 & LK3
    LK1 & LK2 & LK3 <--> A1 & A2 & A3
    A1 & A2 & A3 --> Redis
    A1 & A2 & A3 --> Mongo
```

### Capacity Planning

| Concurrent Calls | Agent Workers | LiveKit Nodes | Redis | MongoDB |
|-----------------|---------------|---------------|-------|---------|
| 1-50 | 2 | 1 | t3.small | t3.small |
| 50-200 | 4-8 | 2 | r6g.large | r6g.large |
| 200-500 | 8-16 | 4 | r6g.xlarge | r6g.xlarge |
| 500+ | Auto-scale | Auto-scale | Cluster | Replica Set |

---

## Error Handling

### Failure Recovery

```mermaid
flowchart TB
    subgraph errors["Error Types"]
        STTFail["STT Failure"]
        LLMFail["LLM Timeout"]
        TTSFail["TTS Error"]
        NetworkFail["Network Issue"]
    end

    subgraph recovery["Recovery Actions"]
        Retry["Retry with Backoff"]
        Fallback["Use Fallback"]
        Graceful["Graceful Degradation"]
        Disconnect["Clean Disconnect"]
    end

    STTFail --> Retry
    LLMFail --> Fallback
    TTSFail --> Retry
    NetworkFail --> Graceful

    Retry -->|Max Retries| Disconnect
    Fallback -->|"Claude → Groq"| Continue["Continue Call"]
    Graceful -->|Reconnect| Continue
```

---

## Outbound Call System

### Batch Processing Architecture

```mermaid
flowchart TB
    subgraph input["Campaign Input"]
        API["REST API<br/>POST /queue/enqueue"]
        Dashboard["Dashboard<br/>Campaign Manager"]
    end

    subgraph queue["Queue Layer"]
        subgraph redis["Redis Queues"]
            Pending["Pending ZSET<br/>priority + scheduledAt"]
            Retry["Retry ZSET<br/>nextRetryAt"]
            InProgress["In-Progress SET<br/>TTL 1hr"]
        end
        MongoDB["MongoDB<br/>CallQueueItem"]
    end

    subgraph processor["Batch Processor"]
        Worker["Batch Worker"]
        RateLimiter["Rate Limiter<br/>per-provider"]
        RetryEngine["Retry Engine"]
    end

    subgraph calling["Call Execution"]
        LiveKit["LiveKit<br/>Room + SIP"]
        Agent["Voice Agent"]
        SIP["Outbound SIP<br/>Trunk"]
    end

    subgraph outcomes["Outcomes"]
        Success["Success<br/>confirmed, rescheduled"]
        RetryQueue["Retry<br/>no_answer, busy"]
        Escalation["Escalation<br/>HumanEscalation"]
    end

    API --> Pending
    Dashboard --> Pending
    Pending --> Worker
    Retry --> Worker
    MongoDB <--> Worker
    Worker --> RateLimiter
    RateLimiter --> LiveKit
    LiveKit <--> Agent
    LiveKit --> SIP
    Agent --> Success
    Agent --> RetryQueue
    Agent --> Escalation
    RetryQueue --> RetryEngine
    RetryEngine --> Retry
    Escalation --> MongoDB
```

### Call Queue Lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: Enqueue call
    pending --> in_progress: Batch picks up
    in_progress --> completed: Terminal disposition
    in_progress --> retry_pending: Retryable disposition
    in_progress --> exhausted: Max retries
    retry_pending --> pending: Retry time reached
    exhausted --> [*]: Create escalation
    completed --> [*]

    note right of pending: Ready for processing
    note right of in_progress: Call active
    note right of retry_pending: Waiting for retry window
    note right of exhausted: Needs human follow-up
```

### Retry Logic Flow

```mermaid
flowchart TB
    Start["Call Completed"]
    CheckDisp{"Terminal<br/>Disposition?"}
    CheckRetry{"Retries<br/>Remaining?"}
    CheckDaily{"Within Daily<br/>Limit?"}
    CalcDelay["Calculate<br/>Retry Delay"]
    AdjustWindow["Adjust for<br/>Call Window"]
    Schedule["Schedule<br/>Retry"]
    Complete["Mark<br/>Complete"]
    Escalate["Create<br/>Escalation"]

    Start --> CheckDisp
    CheckDisp -->|Yes| Complete
    CheckDisp -->|No| CheckRetry
    CheckRetry -->|No| Escalate
    CheckRetry -->|Yes| CheckDaily
    CheckDaily -->|No| Escalate
    CheckDaily -->|Yes| CalcDelay
    CalcDelay --> AdjustWindow
    AdjustWindow --> Schedule
```

### Rate Limiting

```mermaid
flowchart LR
    subgraph providers["Provider Limits"]
        DG["Deepgram<br/>100/min, 10 concurrent"]
        CA["Cartesia<br/>60/min, 5 concurrent"]
        GR["Groq<br/>100/min, 5 concurrent"]
        TW["Twilio<br/>100/min, 10 concurrent"]
    end

    subgraph limiter["Rate Limiter"]
        Counter["Redis Counter<br/>per-minute"]
        Concurrent["Concurrent<br/>Tracker"]
        Wait["Wait Queue"]
    end

    subgraph result["Result"]
        Allow["Allow<br/>Request"]
        Delay["Delay<br/>Request"]
    end

    DG & CA & GR & TW --> Counter
    Counter --> Concurrent
    Concurrent -->|Under limit| Allow
    Concurrent -->|Over limit| Wait
    Wait --> Delay
```

---

## Integration Points

### Backend API Integration

```mermaid
sequenceDiagram
    participant Agent
    participant Backend as ClinicaMind Backend
    participant EHR as EHR System

    Agent->>Backend: GET /api/patients/lookup?phone=+1234567890
    Backend->>EHR: Query patient
    EHR-->>Backend: Patient data
    Backend-->>Agent: { patientId, name, appointments }

    Agent->>Backend: POST /api/appointments/{id}/confirm
    Backend->>EHR: Update appointment
    EHR-->>Backend: Confirmed
    Backend-->>Agent: { success: true }
```

### Event Publishing

```mermaid
flowchart LR
    subgraph events["Voice Events"]
        Started["call.started"]
        Ended["call.ended"]
        Confirmed["appointment.confirmed"]
        Rescheduled["appointment.rescheduled"]
    end

    subgraph handlers["Event Handlers"]
        Analytics["Analytics"]
        Notifications["Notifications"]
        Sync["EHR Sync"]
    end

    Started --> Analytics
    Ended --> Analytics & Notifications
    Confirmed --> Sync & Notifications
    Rescheduled --> Sync & Notifications
```
