# RecoverBOX – Cloud Backup & Disaster Recovery Platform

RecoverBOX is a cloud-based backup and disaster recovery platform designed to manage document storage, create backups, verify data integrity, and restore backed-up files.

<img width="750" height="450" alt="01-dashboard" src="https://github.com/user-attachments/assets/77efbfbe-56c5-4b28-9647-6cf44431d434" />

The project combines a React-based frontend, Node.js backend, Docker containerization, and AWS infrastructure to demonstrate practical cloud administration, storage management, backup operations, and disaster recovery.

---

## Project Overview

RecoverBOX demonstrates important cloud infrastructure and disaster recovery concepts:

* Cloud-based file storage
* Backup creation and management
* SHA-256 data integrity verification
* File restoration and recovery
* AWS infrastructure integration
* Application health monitoring
* Containerized application deployment

Current Status: The AWS-backed implementation has been deployed and tested. An independent local version is currently under development.

---

## Key Features

**1. Dashboard** 

Provides an application dashboard for accessing RecoverBOX functionality and viewing available operational information.

**2. File Management**

* Upload files through the application.
* Retrieve and list stored files.
* Delete stored files.
* Backend integration with cloud storage.

**3. Backup Management**

* Create backups of stored files.
* Maintain backup records.
* Access backup-related operations through the application backend.

**4. SHA-256 Integrity Verification**

RecoverBOX uses SHA-256 checksums to verify file integrity during recovery.

The system calculates and compares file hashes to determine whether restored files match their original contents.

A successful recovery test confirmed that two restored files had matching SHA-256 hashes.

**5. Disaster Recovery**

The application includes a recovery workflow for restoring backed-up files.

Verified AWS-backed recovery test results:

Metric	Result
Files restored	2
Files skipped	0
Files failed	0
SHA-256 verification	Passed for both files

**6. Monitoring and Health Checks**

* Backend health and monitoring endpoints.
* Application availability checks.
* AWS infrastructure monitoring configured through Amazon CloudWatch.

**7. Authentication**

The backend uses authentication to protect application API operations.

Unauthenticated access to protected file endpoints was tested and returned HTTP 401.

---

## Architecture

RecoverBOX uses a frontend-backend architecture supported by Docker and AWS infrastructure.

**Application Components**

Component	Technology
Frontend	React, TypeScript, Vite
Backend	Node.js, Express
Reverse Proxy	Nginx
Containerization	Docker, Docker Compose
Cloud Compute	Amazon EC2
Block Storage	Amazon EBS
Object Storage	Amazon S3
Identity and Access Management	AWS IAM
Monitoring	Amazon CloudWatch
Container Image Registry	GitHub Container Registry

## Architecture Diagram
<img width="750" height="450" alt="ArchitectureDiagramRecoverBOX" src="https://github.com/user-attachments/assets/ffee3c21-e772-41af-8766-97e2cf2afbd8" />

---

## AWS Infrastructure

The AWS-backed implementation uses the following services:

AWS Service	Purpose
Amazon EC2	Hosts the application
Amazon EBS	Provides persistent block storage
Amazon S3	Stores cloud backup data
AWS IAM	Controls application access to AWS resources
Amazon CloudWatch	Supports infrastructure monitoring

## Infrastructure Details

* Application deployed on an Ubuntu EC2 instance.
* Persistent EBS storage mounted for application data.
* S3 bucket configured for backup storage.
* S3 Block Public Access enabled.
* S3 bucket versioning enabled.
* IAM role used for EC2 access to AWS services.
* CloudWatch configured for infrastructure monitoring.

*AWS Region: ap-south-1 (Asia Pacific – Mumbai)*

---

## Backup and Recovery Workflow

1. A user uploads a document through the application.
2. The backend processes the request and stores the document.
3. Backup operations create backup data.
4. SHA-256 checksums are used for integrity verification.
5. A recovery operation retrieves backed-up data.
6. Restored files are checked against their original SHA-256 hashes.
7. Recovery results are recorded by the application.

The AWS-backed recovery workflow has been tested successfully with two restored files and matching SHA-256 checksums.

---

## SHA-256 Integrity Verification

SHA-256 is a cryptographic hashing algorithm that produces a 256-bit hash, generally represented as a 64-character hexadecimal string.

RecoverBOX uses SHA-256 to verify that restored files retain their original contents.

Example command:

shasum -a 256 document.pdf

If the original and restored files produce identical SHA-256 hashes, their contents match.

This provides a practical way to detect accidental changes or corruption during backup and recovery operations.

---

## Containerization and CI/CD

RecoverBOX uses Docker to package its frontend and backend services.

The project also uses GitHub Container Registry (GHCR) to store container images.

This supports consistent application deployment across environments.

---

## CloudWatch Monitoring and SNS Alerting
RecoverBOX integrates with Amazon CloudWatch and Amazon SNS to monitor the health, resource usage, and storage status of the production EC2 instance (recoverbox-server) in *ap-south-1*. Live alarm states, EC2 instance statuses, backup and recovery job counts, and backend operational logs are surfaced directly inside the application dashboard. 


**Monitored CloudWatch Alarms**
Seven active CloudWatch alarms continuously evaluate both OS-level metrics (published via the CloudWatch Agent under the RecoverBox namespace) and native AWS EC2 metrics: 

Custom Storage & Memory Metrics (RecoverBox namespace) 
* RecoverBox-AppData-Disk (RecoverBox/disk_used_percent): Tracks disk utilization on the mounted EBS application data volume (/srv/app-data, nvme1n1, ext4). 
* RecoverBox-Root-Disk (RecoverBox/disk_used_percent): Tracks root filesystem utilization (/, nvme0n1p1, ext4). 
* RecoverBox-High-Memory (RecoverBox/mem_used_percent): Monitors host memory usage on the production instance.
  
EC2 & EBS Health Metrics (AWS/EC2 namespace) 
* recoverbox-high-cpu-alarm (AWS/EC2/CPUUtilization): Detects elevated CPU usage on recoverbox-server. 
* StatusCheckFailed_AttachedEBS (AWS/EC2/StatusCheckFailed_AttachedEBS): Monitors attached EBS volume health and reachability. 
* recoverbox-ec2-instance-health-alarm (AWS/EC2/StatusCheckFailed_Instance): Detects instance-level status check failures. 
* recoverbox-ec2-system-health-alarm (AWS/EC2/StatusCheckFailed_System): Detects underlying AWS host or system status check failures. 

<img width="750" height="450" alt="logs(1)" src="https://github.com/user-attachments/assets/386be6cb-888a-4ee4-95b4-054fa9dd3fee" />

**Amazon SNS Alerting**

<img width="750" height="250" alt="SNS Confirmstion" src="https://github.com/user-attachments/assets/537ab6ce-c5a0-4b68-94fd-b5278ffb4434" />


* CloudWatch alarms are connected to the recoverbox-alerts Amazon SNS topic to trigger automated alert notifications whenever a metric crosses its configured threshold or a status check fails.
* This provides immediate visibility into disk capacity pressure on /srv/app-data, memory or CPU spikes, and EC2 or attached EBS failures, helping ensure backup and recovery operations remain reliable.
  
**Dashboard Observability**
* Displays live EC2 infrastructure status in *ap-south-1*, separating the active production server (recoverbox-server, t3.micro) from stopped recovery and test instances. 
* Aggregates CloudWatch alarm states alongside backup/recovery job totals and backend application error logs in a single view. 

---

## Local Version – Under Development

An independent local version of RecoverBOX is currently under development.

The objective is to make the application demonstrable on a local machine without depending on an active AWS account.

The intended local environment uses Docker Compose.

The local version is not yet complete. Local end-to-end backup discovery and restoration workflows still require development and testing.

Until those workflows are completed and verified, the AWS-backed deployment remains the validated disaster recovery implementation.

---

## Security Considerations

The implementation includes the following security measures:

* AWS access is handled through the backend rather than exposing AWS credentials in the frontend.
* IAM roles are used for AWS resource access.
* S3 public access is blocked.
* Authentication protects backend API operations.
* SHA-256 checksums support file integrity verification.

Important: AWS access keys and other sensitive credentials should never be committed to the repository.

---

## Application Screenshots

The following section contains placeholders for 19 RecoverBOX screenshots.

Place your screenshots inside docs/screenshots/ using the filenames below. Update the paths if your actual filenames differ.

1. Dashboard
<img width="750" height="450" alt="01-dashboard" src="https://github.com/user-attachments/assets/42fee52b-e016-47b3-955d-441183afe3d0" />

2. Document Management & Upload
<img width="750" height="450" alt="02-file-management" src="https://github.com/user-attachments/assets/da5d9679-5fcc-4793-9816-6dfaa38110fc" />

3. Backup Management & S3 Snapshots
<img width="750" height="450" alt="03-backup-management" src="https://github.com/user-attachments/assets/b7e2667a-d9e8-4b71-8980-78aa247385b8" />

4. Disaster Recovery & S3 Restore Interface
<img width="750" height="450" alt="04-recovery-interface png " src="https://github.com/user-attachments/assets/0d2a9d67-0b11-46e4-96da-bdf06a3a8528" />

5. CloudWatch Monitoring Dashboard
<img width="750" height="450" alt="05-monitoring-dashboard png " src="https://github.com/user-attachments/assets/669beeed-486d-4eda-bce7-b86f495e6c63" />

6. AWS EC2 Instance Configuration
<img width="750" height="450" alt="06-ec2-instance" src="https://github.com/user-attachments/assets/4423a799-4457-4f04-9bd0-2feb7d36d131" />

7. AWS EBS Encrypted Volume
<img width="750" height="450" alt="07-ebs-volume" src="https://github.com/user-attachments/assets/943ab2b7-3ffc-4f5c-a56a-25647b866409" />

8. Amazon S3 Backup Bucket
<img width="750" height="450" alt="08-s3-backup-bucket" src="https://github.com/user-attachments/assets/98277163-389f-4e81-b236-9b93a939bae8" />

9. Amazon CloudWatch Alarms
<img width="750" height="450" alt="09-cloudwatch" src="https://github.com/user-attachments/assets/a73d777f-d65e-4cc0-84bc-410091703ae8" />

10. AWS IAM Role & Policies
<img width="750" height="450" alt="10-iam-configuration" src="https://github.com/user-attachments/assets/9a0294aa-c8fb-4ea3-8b65-d8997de40596" />

11. Docker Containers Deployment 
<img width="750" height="450" alt="11-docker-containers" src="https://github.com/user-attachments/assets/e6d42f6d-b637-4fed-86e7-fcea3c5f347e" />

12. EBS Volume Mount Verification
<img width="750" height="450" alt="12-ebs-mount-verification" src="https://github.com/user-attachments/assets/7a321109-c3d7-4b29-a4d7-d02d2ae57c70" />

13. S3 Backup CLI Verification
<img width="750" height="450" alt="13-s3-backup-verification" src="https://github.com/user-attachments/assets/77c94862-5a54-4d8b-b8c0-698e6d78f319" />

14. IAM Role Identity Verification (STS) 
<img width="750" height="450" alt="14-iam-identity-verification" src="https://github.com/user-attachments/assets/ea2df60c-79be-49b3-bc99-9f9db3081a70" />

15. Application API Health Check
<img width="750" height="450" alt="15-application-health-check" src="https://github.com/user-attachments/assets/92939831-a1b3-4059-9c73-f9499d49e9ab" />

16. GitHub Actions CI/CD Deployment 
<img width="750" height="450" alt="16-github-actions-deployment" src="https://github.com/user-attachments/assets/567622d5-c268-4223-a182-2e194b30dad8" />

17. Automated S3 Backup Execution
<img width="750" height="450" alt="17-backup-execution" src="https://github.com/user-attachments/assets/3da1bd06-2778-459c-93a5-23ce0114a105" />

18. S3 Disaster Recovery Restore Test
<img width="750" height="450" alt="18-recovery-test" src="https://github.com/user-attachments/assets/a409f53c-499d-49d9-b0f0-563bcb940b50" />

19. SHA-256 & Byte-Level Recovery Verification
<img width="750" height="450" alt="19-recovery-verification" src="https://github.com/user-attachments/assets/dc3aa5e4-257e-44df-a1fc-87d37125513c" />

---

## Project Status

Component	Status
React frontend	Implemented
Node.js / Express backend	Implemented
Authentication	Implemented and tested
File upload and management	Implemented and tested
Backup operations	Implemented and tested
SHA-256 verification	Tested
AWS S3 integration	Tested
AWS EC2 deployment	Tested
EBS persistent storage	Tested
Disaster recovery	Successfully tested
CloudWatch monitoring	Configured
Docker containerization	Implemented
GHCR container images	Available
Independent local recovery	Under development

---

## Future Improvements

* Complete independent local backup and recovery workflows.
* Improve automated backup scheduling.
* Expand recovery testing.
* Improve monitoring and alerting.
* Enhance backup retention management.
* Add more comprehensive failure and recovery scenarios.

---


