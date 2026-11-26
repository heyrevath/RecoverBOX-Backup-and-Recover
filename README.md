# RecoverBox — AWS Cloud Backup & Disaster Recovery Platform

A modern, professional enterprise SaaS frontend for **RecoverBox**, built with React 18, Vite, TypeScript, Tailwind CSS, React Router, Recharts, Axios, and Lucide React.

## 🚀 Features

### 1. 📊 Executive & Operational Dashboard
- **Protected Fleet Overview:** Real-time EC2 instance health, state badges (running/stopped/terminated), and per-instance CPU meters.
- **Storage Metrics:** Capacity, allocation, and utilization gauges across AWS EBS volumes and S3 DR vaults.
- **Interactive Telemetry Charts:** 24-hour historical CPU, RAM, disk I/O, and network bandwidth charts with customized gradients and tooltips powered by Recharts.
- **RPO & SLA Status:** Point-in-time recovery health, successful/failed snapshot summaries, and quick failover actions.

### 2. 🗄️ S3 Document & File Manager
- **File & Folder Navigation:** Directory tree browsing within S3 DR vaults (`s3://recoverbox-prod-backups`).
- **Drag & Drop Upload:** Drop files directly into the browser to simulate KMS-encrypted S3 multipart uploads.
- **Preview & Inspection Drawer:** Detailed metadata inspector displaying S3 Object Key, Content Type, Storage Class (`STANDARD_IA`), KMS encryption, and last modified dates.
- **Actions:** Secure download links, multi-item batch selection, and deletion.

### 3. 💾 Automated Backup Manager
- **Manual Snapshot Trigger:** On-demand modal wizard to initiate immediate EBS volume snapshots or EC2 AMI images.
- **Snapshot Catalog:** Full tabular history with snapshot IDs, source resources, backup types (Snapshot, Incremental, Full), retention windows, sizes, and live progress indicators.
- **Filtering & Search:** Real-time search by name/resource and status tabs (All, Completed, Running, Failed).

### 4. 🔄 Disaster Recovery & Restoration Wizard
- **Point-in-Time Selector:** Radio selection of validated, cryptographic-checked snapshots.
- **Target Configuration:** Availability Zone routing (`ap-south-1a`, `ap-south-1b`, `ap-south-1c`), target volume name, and VPC configuration.
- **Restoration Safety Confirmation:** Safeguard confirmation modal before triggering resource provisioning.
- **Real-Time Progress Simulation:** Live animated percentage bar tracking volume block restoration stages.
- **Audit History:** Tabular record of all historical restoration runs with operator identity.

### 5. 📈 CloudWatch Monitoring & Alarms
- **Live Infrastructure Telemetry:** 24-hour trace for CPU, Memory, Disk Space, and Network Bandwidth with reference alarm threshold markers.
- **CloudWatch Alarm Center:** Active status monitors (OK, ALARM, INSUFFICIENT_DATA) tracking EC2, EBS, and network thresholds.
- **Node Health Checks:** AWS 2/2 status check indicators for the entire EC2 fleet.

### 6. 📜 Activity Logs & Audit Journal
- **Centralized Event Journal:** Filterable log stream covering Backup, Recovery, System, and Application events.
- **Severity Classification:** Critical, High, Medium, Low, and Info badges.
- **Search & Filter:** Instant search by message, ARN, or operator, plus dropdown filters.
- **CSV Audit Export:** One-click CSV export for compliance reporting.

### 7. ⚙️ AWS DR Settings & Policies
- **Topology Configuration:** Primary AWS Region (`ap-south-1`) and secondary cross-region failover (`ap-southeast-1`).
- **Vault Policies:** S3 bucket identifiers, KMS encryption (`SSE-KMS`), and versioning policies.
- **Backup Window:** Daily execution time, retention duration, and worker concurrency limits.
- **Event Routing:** SNS notifications and alert preferences for backup and recovery triggers.
- **Zero-Trust Security Notice:** Verification that frontend code never stores or exposes AWS credentials; all cloud operations execute via backend IAM roles.

---

## 🛠️ Architecture & Tech Stack

| Layer | Technology |
|---|---|
| **Framework** | React 18 + TypeScript |
| **Build Tool** | Vite 6 |
| **Routing** | React Router v6 (`BrowserRouter`) |
| **Styling** | Tailwind CSS v3 (Enterprise palette: Navy, Slate, Blue, Emerald) |
| **Data Visualization** | Recharts (Area, Bar, and Line charts) |
| **API Client** | Axios (configured with interceptors, bearer tokens, error handling) |
| **Icons** | Lucide React |

---

## 🔒 Security Guarantees
- **No Client-Side AWS Credentials:** All AWS API calls (EC2, EBS, S3, CloudWatch) are dispatched through Node.js backend endpoints defined in `src/services/api.ts`.
- **Environment Variables:** Only non-sensitive runtime configurations (`VITE_API_BASE_URL`, `VITE_AWS_REGION`) are prefixed with `VITE_`.

---

## 💻 Getting Started

```bash
# Navigate to project directory
cd /Users/revath/.gemini/antigravity/scratch/recoverbox

# Install dependencies (already installed)
npm install

# Run development server
npm run dev

# Run TypeScript check & build production bundle
npm run build

# Preview production build
npm run preview
```
