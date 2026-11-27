output "instance_id" {
  description = "Temporary DR EC2 instance ID."
  value       = aws_instance.dr.id
}

output "public_ip" {
  description = "Public IPv4 address of the temporary DR EC2 instance."
  value       = aws_instance.dr.public_ip
}

output "app_data_volume_id" {
  description = "Separate 5 GB gp3 app-data EBS volume ID."
  value       = aws_ebs_volume.app_data.id
}

output "security_group_id" {
  description = "Dedicated temporary DR security group ID."
  value       = aws_security_group.dr.id
}

output "availability_zone" {
  description = "Availability zone of the temporary DR EC2 instance and EBS volume."
  value       = data.aws_subnet.target.availability_zone
}

output "ssh_command_hint" {
  description = "SSH connection template for the temporary DR instance."
  value       = "ssh -i <PATH_TO_KEY_PEM> ubuntu@${aws_instance.dr.public_ip}"
}
