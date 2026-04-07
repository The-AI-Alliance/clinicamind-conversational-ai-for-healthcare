# Capacity Planning Guide

This document outlines the capacity limits, scaling considerations, and infrastructure options for the conversational-infra voice agent platform.

---

## Current Infrastructure

### EC2 Instance: `t3.small`

| Resource | Value |
|----------|-------|
| vCPUs | 2 |
| Memory | 2 GB |
| Network | Up to 5 Gbps |
| Location | us-east-1 |
| IP | 54.198.5.168 |

### Services Running on Instance

| Service | Memory Usage | Notes |
|---------|--------------|-------|
| LiveKit Server | ~200-400 MB | WebRTC media routing |
| LiveKit SIP | ~100-200 MB | SIP/PSTN bridge |
| Voice Agent (PM2) | ~500 MB - 1 GB | LLM, STT, TTS, VAD |
| Redis | ~50-100 MB | Call state |
| MongoDB | ~200-400 MB | Call history |
| MinIO | ~100-200 MB | Recording storage |

**Total baseline:** ~1.2-2.3 GB (leaves little headroom on t3.small)

---

## Per-Call Resource Usage

Each concurrent call consumes:

| Resource | Usage | Notes |
|----------|-------|-------|
| Memory | 100-200 MB | LLM context, audio buffers, STT/TTS streams |
| CPU | 10-20% of 1 vCPU | VAD processing, Krisp noise cancellation |
| Network | 100-200 kbps | Bidirectional audio (G.711/Opus) |
| Ports | 1 RTC port | From range 10000-20000 |

---

## Capacity by Instance Type

### Single Instance Limits

| Instance | vCPUs | Memory | Max Concurrent Calls | Monthly Cost |
|----------|-------|--------|---------------------|--------------|
| t3.small | 2 | 2 GB | **5-10** (memory constrained) | ~$15 |
| t3.medium | 2 | 4 GB | **20-30** | ~$30 |
| t3.large | 2 | 8 GB | **40-50** | ~$60 |
| t3.xlarge | 4 | 16 GB | **80-100** | ~$120 |
| c5.xlarge | 4 | 8 GB | **60-80** (CPU optimized) | ~$125 |

### Multi-Instance Scaling

| Concurrent Calls | Agent Workers | LiveKit Nodes | Architecture |
|-----------------|---------------|---------------|--------------|
| 1-50 | 1-2 | 1 | Single EC2 |
| 50-200 | 4-8 | 2 | Multiple EC2 + Load Balancer |
| 200-500 | 8-16 | 4 | EKS cluster |
| 500+ | Auto-scale | Auto-scale | EKS + HPA |

---

## Current Configuration

### Software Limits (configurable in `.env`)

```bash
# Outbound call limits
MAX_CONCURRENT_CALLS=5          # Matches t3.small capacity
BATCH_SIZE=25                   # Calls per batch
BATCH_INTERVAL=60000            # 1 minute between batches
DAILY_CALL_LIMIT=500            # Max calls per day
```

### PM2 Memory Guard

```bash
pm2 start "pnpm agent:livekit:dev" --name livekit-agent --max-memory-restart 1G
```

This prevents the agent from consuming all available memory and freezing the instance.

---

## Known Limitations

### t3.small (Current)

- **Memory pressure**: Agent freezes under load with 2GB RAM
- **Practical limit**: 5-10 concurrent calls
- **Not recommended** for production workloads

### Recommended Minimum: t3.medium

- 4GB RAM provides adequate headroom
- Handles 20-30 concurrent calls safely
- Cost-effective for low-medium volume

---

## Scaling Options

### Option 1: Vertical Scaling (Simple)

Upgrade the EC2 instance:

```bash
# Stop instance, change type, restart
aws ec2 stop-instances --instance-ids i-xxxxx
aws ec2 modify-instance-attribute --instance-id i-xxxxx --instance-type t3.large
aws ec2 start-instances --instance-ids i-xxxxx
```

**Pros:** Simple, no architecture changes
**Cons:** Single point of failure, limited ceiling (~100 calls)

### Option 2: Horizontal Scaling (EC2 Fleet)

Multiple EC2 instances behind a load balancer:

```
                    ┌─────────────────┐
                    │   Application   │
                    │  Load Balancer  │
                    └────────┬────────┘
              ┌──────────────┼──────────────┐
              ▼              ▼              ▼
       ┌──────────┐   ┌──────────┐   ┌──────────┐
       │  Agent 1 │   │  Agent 2 │   │  Agent 3 │
       │ t3.medium│   │ t3.medium│   │ t3.medium│
       └──────────┘   └──────────┘   └──────────┘
```

**Pros:** Higher availability, scales to ~200 calls
**Cons:** Manual scaling, complex state management

### Option 3: EKS (Kubernetes)

See [EKS Scaling Architecture](#eks-scaling-architecture) below.

---

## EKS Scaling Architecture

Amazon EKS provides auto-scaling, self-healing, and container orchestration for high-volume deployments.

### Architecture Overview

```
                         ┌──────────────────────────────────────┐
                         │            AWS EKS Cluster           │
                         │                                      │
    ┌─────────┐         │  ┌─────────────────────────────────┐ │
    │ Twilio  │────────▶│  │     LiveKit Ingress (NLB)       │ │
    │   SIP   │         │  └───────────────┬─────────────────┘ │
    └─────────┘         │                  │                   │
                         │  ┌──────────────┴──────────────┐    │
                         │  │      LiveKit Server Pod      │    │
                         │  │  (Deployment, 2-10 replicas) │    │
                         │  └──────────────┬──────────────┘    │
                         │                 │                   │
                         │  ┌──────────────┴──────────────┐    │
                         │  │     Voice Agent Pods         │    │
                         │  │  (Deployment, HPA enabled)   │    │
                         │  │                              │    │
                         │  │  ┌────────┐ ┌────────┐       │    │
                         │  │  │Agent 1 │ │Agent 2 │ ...   │    │
                         │  │  └────────┘ └────────┘       │    │
                         │  └─────────────────────────────┘    │
                         │                                      │
                         │  ┌─────────────────────────────────┐ │
                         │  │   Stateful Services             │ │
                         │  │   - Redis (ElastiCache)         │ │
                         │  │   - MongoDB (DocumentDB/Atlas)  │ │
                         │  │   - MinIO (S3)                  │ │
                         │  └─────────────────────────────────┘ │
                         └──────────────────────────────────────┘
```

### EKS Components

#### 1. Node Groups

```yaml
# Managed node group for voice agents
nodeGroups:
  - name: voice-agents
    instanceTypes:
      - c5.xlarge      # CPU optimized for audio processing
      - c5.2xlarge
    minSize: 2
    maxSize: 20
    desiredSize: 3
    labels:
      workload: voice-agent
```

#### 2. Voice Agent Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: voice-agent
spec:
  replicas: 3
  selector:
    matchLabels:
      app: voice-agent
  template:
    metadata:
      labels:
        app: voice-agent
    spec:
      containers:
        - name: voice-agent
          image: your-ecr-repo/voice-agent:latest
          resources:
            requests:
              memory: "1Gi"
              cpu: "500m"
            limits:
              memory: "2Gi"
              cpu: "1000m"
          env:
            - name: LIVEKIT_URL
              value: "wss://livekit.internal"
            - name: REDIS_URL
              valueFrom:
                secretKeyRef:
                  name: voice-agent-secrets
                  key: redis-url
```

#### 3. Horizontal Pod Autoscaler

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: voice-agent-hpa
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: voice-agent
  minReplicas: 2
  maxReplicas: 50
  metrics:
    - type: Pods
      pods:
        metric:
          name: active_calls
        target:
          type: AverageValue
          averageValue: "10"    # Scale when avg calls per pod > 10
    - type: Resource
      resource:
        name: memory
        target:
          type: Utilization
          averageUtilization: 70
```

#### 4. LiveKit Server (StatefulSet)

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: livekit
spec:
  replicas: 2
  serviceName: livekit
  template:
    spec:
      containers:
        - name: livekit
          image: livekit/livekit-server:latest
          ports:
            - containerPort: 7880
            - containerPort: 7881
          resources:
            requests:
              memory: "2Gi"
              cpu: "1000m"
```

### EKS Benefits

| Benefit | Description |
|---------|-------------|
| **Auto-scaling** | HPA scales pods based on call volume or CPU/memory |
| **Self-healing** | Failed pods automatically replaced |
| **Rolling updates** | Zero-downtime deployments |
| **Resource efficiency** | Better bin-packing of workloads |
| **Cost optimization** | Spot instances for non-critical workloads |
| **Observability** | Native integration with CloudWatch, Prometheus |

### EKS Considerations

| Consideration | Details |
|---------------|---------|
| **Complexity** | Requires Kubernetes expertise |
| **Cost** | EKS control plane: $0.10/hour (~$73/month) + node costs |
| **Networking** | Need to handle UDP for WebRTC (host networking or NodePort) |
| **State management** | Calls are stateful; need sticky sessions or external state |
| **LiveKit specifics** | LiveKit has native k8s support but requires careful port configuration |

### EKS Cost Estimate

| Component | Monthly Cost |
|-----------|--------------|
| EKS Control Plane | $73 |
| 3x c5.xlarge nodes | ~$375 |
| NAT Gateway | ~$45 |
| Load Balancer | ~$20 |
| **Total** | **~$513/month** |

*Supports 150-300 concurrent calls with auto-scaling*

### Migration Path

1. **Phase 1**: Containerize voice agent (create Dockerfile)
2. **Phase 2**: Set up EKS cluster with Terraform
3. **Phase 3**: Deploy LiveKit to EKS
4. **Phase 4**: Deploy voice agents with HPA
5. **Phase 5**: Migrate stateful services (Redis → ElastiCache, MongoDB → DocumentDB)
6. **Phase 6**: Update DNS and cutover

---

## Recommendations

### For Current Needs (< 50 calls)

1. **Immediate**: Upgrade to `t3.medium` ($30/month)
2. **Set** `MAX_CONCURRENT_CALLS=25`
3. **Monitor** memory usage via CloudWatch

### For Growth (50-200 calls)

1. **Deploy** 2-3 `t3.large` instances
2. **Add** Application Load Balancer
3. **Externalize** Redis (ElastiCache) and MongoDB (DocumentDB)

### For Scale (200+ calls)

1. **Migrate** to EKS
2. **Implement** HPA with custom metrics
3. **Use** Spot instances for cost savings

---

## Monitoring Capacity

### Key Metrics to Watch

```bash
# Memory usage (should stay < 80%)
free -m

# CPU usage
top -bn1 | grep "Cpu(s)"

# Active calls (from agent logs)
pm2 logs livekit-agent | grep "active_calls"

# Network connections
ss -tunp | grep -c ESTAB
```

### CloudWatch Alarms

Set alerts for:
- Memory utilization > 80%
- CPU utilization > 70%
- Network packets dropped > 0

---

## References

- [LiveKit Deployment Guide](https://docs.livekit.io/deploy/)
- [LiveKit Kubernetes Helm Chart](https://github.com/livekit/livekit-helm)
- [AWS EKS Best Practices](https://aws.github.io/aws-eks-best-practices/)
- [Twilio SIP Trunking](https://www.twilio.com/docs/sip-trunking)
