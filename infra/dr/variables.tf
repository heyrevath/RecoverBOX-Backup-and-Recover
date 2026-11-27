variable "aws_region" {
  description = "AWS region for the temporary DR environment."
  type        = string
  default     = "ap-south-1"
}

variable "aws_profile" {
  description = "Local AWS CLI profile used to provision temporary DR resources."
  type        = string
  default     = "recoverbox-sdk"
}

variable "vpc_id" {
  description = "Existing VPC ID where the temporary DR security group is created."
  type        = string
  default     = "vpc-0ec33347ff11f4dd9"
}

variable "subnet_id" {
  description = "Existing public subnet ID where the temporary DR EC2 instance is launched."
  type        = string
  default     = "subnet-0ce3c45b83e359eb3"
}

variable "ami_id" {
  description = "Optional explicit Ubuntu 24.04 x86_64 AMI ID. Leave null to use the latest Canonical Ubuntu 24.04 gp3 AMI from data.aws_ami.ubuntu."
  type        = string
  default     = "ami-032eca770b5d15e72"
}

variable "instance_profile_name" {
  description = "Existing IAM instance profile name attached to the DR EC2 instance."
  type        = string
  default     = "recoverbox-ec2-role"
}

variable "operator_cidr" {
  description = "Operator public IPv4 CIDR (/32) allowed for SSH (22) and HTTP (80) access."
  type        = string

  validation {
    condition     = can(cidrhost(var.operator_cidr, 0)) && endswith(var.operator_cidr, "/32") && var.operator_cidr != "0.0.0.0/32"
    error_message = "operator_cidr must be a valid single-host /32 IPv4 CIDR (e.g. 203.0.113.10/32)."
  }
}

variable "key_name" {
  description = "Existing EC2 key pair name for SSH access to the temporary DR instance."
  type        = string

  validation {
    condition     = length(trimspace(var.key_name)) > 0
    error_message = "key_name must be a non-empty EC2 key pair name."
  }
}

variable "instance_type" {
  description = "EC2 instance type for the temporary DR host."
  type        = string
  default     = "t3.micro"
}

variable "root_volume_gb" {
  description = "Root EBS volume size in GiB (gp3)."
  type        = number
  default     = 8

  validation {
    condition     = var.root_volume_gb >= 8
    error_message = "root_volume_gb must be at least 8 GiB."
  }
}

variable "app_data_volume_gb" {
  description = "Separate app-data EBS volume size in GiB (gp3) mounted at /srv/app-data."
  type        = number
  default     = 5

  validation {
    condition     = var.app_data_volume_gb >= 5
    error_message = "app_data_volume_gb must be at least 5 GiB."
  }
}

variable "name_prefix" {
  description = "Name prefix for temporary DR resources."
  type        = string
  default     = "recoverbox-dr-test"
}

variable "project_tag" {
  description = "Project tag applied to all temporary DR resources."
  type        = string
  default     = "RecoverBOX-DR-Test"
}

variable "extra_tags" {
  description = "Optional additional tags merged onto all temporary DR resources."
  type        = map(string)
  default     = {}
}
