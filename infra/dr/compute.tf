locals {
  resolved_ami_id = coalesce(var.ami_id, data.aws_ami.ubuntu.id)
}

resource "aws_instance" "dr" {
  ami                         = local.resolved_ami_id
  instance_type               = var.instance_type
  key_name                    = var.key_name
  subnet_id                   = data.aws_subnet.target.id
  vpc_security_group_ids      = [aws_security_group.dr.id]
  iam_instance_profile        = data.aws_iam_instance_profile.ec2_role.name
  associate_public_ip_address = true

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 2
  }

  root_block_device {
    volume_size           = var.root_volume_gb
    volume_type           = "gp3"
    delete_on_termination = true

    tags = {
      Name = "${var.name_prefix}-root"
    }
  }

  user_data = templatefile("${path.module}/cloud-init/bootstrap.sh.tftpl", {
    app_data_size_gb = var.app_data_volume_gb
  })
  user_data_replace_on_change = true

  tags = {
    Name = var.name_prefix
  }
}
