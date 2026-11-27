provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  default_tags {
    tags = merge(
      {
        Project   = var.project_tag
        ManagedBy = "Terraform"
        Temporary = "true"
      },
      var.extra_tags
    )
  }
}
