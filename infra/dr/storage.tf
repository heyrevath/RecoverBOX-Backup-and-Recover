resource "aws_ebs_volume" "app_data" {
  availability_zone = data.aws_subnet.target.availability_zone
  size              = var.app_data_volume_gb
  type              = "gp3"

  tags = {
    Name = "${var.name_prefix}-appdata"
  }
}

# Before running `terraform destroy`, stop the RecoverBOX containers and unmount
# `/srv/app-data` on the DR host (`docker compose down && sudo umount /srv/app-data`)
# so AWS EBS detachment completes cleanly without `force_detach`.
resource "aws_volume_attachment" "app_data" {
  device_name = "/dev/xvdf"
  volume_id   = aws_ebs_volume.app_data.id
  instance_id = aws_instance.dr.id
}
