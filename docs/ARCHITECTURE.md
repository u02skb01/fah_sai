# Fah Sai architecture

Draft for review. Arbitrum Sepolia test network only.

Solid lines work today. **Dashed lines are planned and not built.**

## System

```mermaid
flowchart LR
    subgraph data[Open satellite data]
        FIRMS[NASA FIRMS<br/>fire points]
        S2[Sentinel-2<br/>images]
    end

    subgraph off[Off chain]
        CHECK[verifier/check.js<br/>fixed burn rules]
        PRIV[(Private plot file<br/>exact location)]
        SCRIPT[scripts/testnet.js]
        GH[(GitHub repo<br/>evidence, images, policy)]
    end

    subgraph chain[Arbitrum Sepolia]
        ESC[FahSaiEscrow]
        CERT[CleanAirCertificate<br/>ERC-721]
        MKT[CertificateMarket]
        USDC[Test USDC]
        KL[Kleros V2 devnet court]
    end

    DASH[Dashboard<br/>HTML]
    SENSOR[Air sensor]

    FIRMS --> CHECK
    S2 --> CHECK
    PRIV --> CHECK
    CHECK --> GH
    GH --> SCRIPT
    SCRIPT -->|report + evidence hash| ESC
    ESC <--> USDC
    ESC -->|challenge + fee| KL
    KL -->|ruling| ESC
    ESC -->|clean season| CERT
    MKT --> CERT
    MKT --> USDC

    ESC -.->|read| DASH
    CERT -.->|read| DASH
    GH -.->|read| DASH
    DASH -.->|buy, retire| MKT
    SENSOR -.->|readings| DASH
    SENSOR -.->|flagReview| ESC
    GH --> AI["AI evidence note<br/>local Gemma"]
    AI -->|note as evidence, after human check| KL
    AI -.->|explains only| DASH
```

## One agreement, start to finish

```mermaid
sequenceDiagram
    actor F as Funder
    actor V as Village
    participant E as Escrow
    actor O as Verifier
    participant K as Kleros court
    actor J as Jurors

    F->>E: fund 10 USDC
    V->>E: sign, choose residue plan
    E->>V: 3 USDC (30%)
    O->>E: report clean or burned, with evidence hash
    alt Nobody challenges within 5 minutes
        O->>E: finalize (anyone can call it)
    else The losing side challenges
        V->>E: challenge and pay the juror fee
        E->>K: createDispute
        J->>K: commit vote, then reveal
        K->>E: rule (1 not burned, 2 burned, 0 refused)
    end
    alt Result is not burned
        E->>V: 7 USDC
        E->>F: Clean Air Certificate
    else Result is burned
        E->>F: 7 USDC back
    end
```

The diagram shows the village challenging a "burned" report. After a "clean" report, only the funder can challenge.

## Agreement states

```mermaid
stateDiagram-v2
    [*] --> Funded: fund
    Funded --> Cancelled: cancel (funder)
    Funded --> Active: sign (village)
    Active --> Reported: report (verifier)
    Active --> Refunded: expire (no report in 30 days)
    Reported --> Paid: finalize, clean
    Reported --> Refunded: finalize, burned
    Reported --> Disputed: challenge
    Disputed --> Paid: ruling
    Disputed --> Refunded: ruling
```

## Trust boundaries

| Part | Who you trust | Check on it |
|---|---|---|
| Burn result | One verifier wallet submits it | The losing side can take it to Kleros |
| Evidence files | GitHub hosts them | Their hash is on chain, so edits can be detected |
| Plot location | Kept private by us | The plot hash on chain commits to the private file |
| Money | The escrow contract | Unaudited |
| Dispute | Kleros jurors | In the demo, our own test wallet held all three votes |
| AI note | Nobody needs to | A person reads it first. It only explains, and can't move money |

More detail: [Kleros, wallets and dashboard guide](KLEROS_AND_DASHBOARD.md).
