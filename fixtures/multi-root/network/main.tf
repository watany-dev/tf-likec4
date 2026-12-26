# The network of each environment, which the app reads from its state. Planned without AWS credentials and never applied.
terraform {
  required_version = ">= 1.9"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
  }
}

provider "aws" {
  region                      = "ap-northeast-1"
  access_key                  = "offline"
  secret_key                  = "offline"
  skip_credentials_validation = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
}

variable "environment" {
  type = string
}

resource "aws_vpc" "main" {
  cidr_block = "10.4.0.0/16"
  tags       = { Name = var.environment }
}

resource "aws_subnet" "app" {
  count      = var.environment == "prod" ? 2 : 1
  vpc_id     = aws_vpc.main.id
  cidr_block = cidrsubnet(aws_vpc.main.cidr_block, 8, count.index)
}

resource "aws_sns_topic" "alerts" {
  name = "${var.environment}-alerts"
}

output "vpc_id" {
  value = aws_vpc.main.id
}

output "app_subnet_ids" {
  value = aws_subnet.app[*].id
}

output "alerts" {
  value = { topic_arn = aws_sns_topic.alerts.arn }
}
