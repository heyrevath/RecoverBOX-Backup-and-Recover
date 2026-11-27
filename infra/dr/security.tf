resource "aws_security_group" "dr" {
  name_prefix = "${var.name_prefix}-sg-"
  description = "Temporary RecoverBOX DR simulation security group"
  vpc_id      = data.aws_vpc.target.id

  tags = {
    Name = "${var.name_prefix}-sg"
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_vpc_security_group_ingress_rule" "ssh" {
  security_group_id = aws_security_group.dr.id
  description       = "Temporary DR SSH from operator /32 IP"
  ip_protocol       = "tcp"
  from_port         = 22
  to_port           = 22
  cidr_ipv4         = var.operator_cidr
}

resource "aws_vpc_security_group_ingress_rule" "http" {
  security_group_id = aws_security_group.dr.id
  description       = "Temporary DR HTTP from operator /32 IP"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = var.operator_cidr
}

resource "aws_vpc_security_group_egress_rule" "all_outbound" {
  security_group_id = aws_security_group.dr.id
  description       = "Allow outbound HTTPS/DNS/AWS API traffic"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}
