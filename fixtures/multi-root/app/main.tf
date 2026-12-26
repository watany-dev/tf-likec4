# An app in the network that another root module makes. Planned without AWS credentials and never applied.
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

data "terraform_remote_state" "network" {
  backend = "local"
  config = {
    path = "${path.module}/../states/${var.environment}/network.tfstate"
  }
}

locals {
  network = data.terraform_remote_state.network.outputs
}

resource "aws_security_group" "app" {
  vpc_id = local.network.vpc_id
}

data "aws_iam_policy_document" "assume_lambda" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "app" {
  name               = "${var.environment}-app"
  assume_role_policy = data.aws_iam_policy_document.assume_lambda.json
}

resource "aws_iam_role_policy" "app" {
  role = aws_iam_role.app.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = "sns:Publish"
      Resource = local.network.alerts.topic_arn
    }]
  })
}

resource "aws_lambda_function" "app" {
  function_name = "${var.environment}-app"
  role          = aws_iam_role.app.arn
  runtime       = "nodejs24.x"
  handler       = "index.handler"
  filename      = "function.zip"

  vpc_config {
    subnet_ids         = local.network.app_subnet_ids
    security_group_ids = [aws_security_group.app.id]
  }

  environment {
    variables = {
      TOPIC_ARN = local.network.alerts.topic_arn
    }
  }
}

# Only production is watched.
resource "aws_cloudwatch_metric_alarm" "errors" {
  count               = var.environment == "prod" ? 1 : 0
  alarm_name          = "${var.environment}-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  comparison_operator = "GreaterThanThreshold"
  statistic           = "Sum"
  threshold           = 0
  period              = 300
  evaluation_periods  = 1
  alarm_actions       = [local.network.alerts.topic_arn]
  dimensions = {
    FunctionName = aws_lambda_function.app.function_name
  }
}
