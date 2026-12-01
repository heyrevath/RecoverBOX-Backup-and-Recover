# RecoverBOX – Cloud Backup & Disaster Recovery Platform

RecoverBOX is a cloud-based backup and disaster recovery platform designed to manage document storage, create backups, verify data integrity, and restore backed-up files.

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

<img width="700" height="450" alt="01-dashboard-overview" src="https://github.com/user-attachments/assets/e8eccb1d-8aba-4367-8f50-94e7f1d009e6" />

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

## 🔄 Backup and Recovery Workflow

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

2. Operational Overview

3. File Management

4. File Upload

5. File Details

6. Backup Management

7. Backup Creation

8. Backup History

9. Backup Verification

10. SHA-256 Integrity Verification

11. Disaster Recovery

12. Recovery Configuration

13. Recovery Execution

14. Recovery Results

15. Monitoring Dashboard

16. System Health

17. Activity Logs

18. Application Settings

19. Docker Deployment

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


