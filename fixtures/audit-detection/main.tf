# Audit logs, detection, alarms and what they tell. Planned without AWS credentials and never applied.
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

data "aws_iam_policy_document" "assume" {
  for_each = toset(["malware-protection-plan.guardduty", "lambda", "synthetics", "firehose", "logs", "config"])
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = [each.key == "synthetics" ? "lambda.amazonaws.com" : "${each.key}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  for_each           = data.aws_iam_policy_document.assume
  name               = "audit-${each.key}"
  assume_role_policy = each.value.json
}

resource "aws_kms_key" "audit" {
  description = "Audit logs"
}

resource "aws_s3_bucket" "audit" {
  bucket_prefix = "audit-"
}

resource "aws_cloudwatch_log_group" "trail" {
  name = "trail"
}

resource "aws_cloudtrail" "main" {
  name                       = "main"
  s3_bucket_name             = aws_s3_bucket.audit.id
  kms_key_id                 = aws_kms_key.audit.arn
  cloud_watch_logs_group_arn = "${aws_cloudwatch_log_group.trail.arn}:*"
  cloud_watch_logs_role_arn  = aws_iam_role.this["logs"].arn
}

resource "aws_cloudwatch_log_metric_filter" "root_login" {
  name           = "root-login"
  log_group_name = aws_cloudwatch_log_group.trail.name
  pattern        = "{ $.userIdentity.type = \"Root\" }"

  metric_transformation {
    name      = "RootLogin"
    namespace = "Audit"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "root_login" {
  alarm_name          = "root-login"
  namespace           = "Audit"
  metric_name         = "RootLogin"
  comparison_operator = "GreaterThanThreshold"
  statistic           = "Sum"
  threshold           = 0
  period              = 300
  evaluation_periods  = 1
  alarm_actions       = [aws_sns_topic.security.arn]
}

resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name          = "triage-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  comparison_operator = "GreaterThanThreshold"
  statistic           = "Sum"
  threshold           = 0
  period              = 300
  evaluation_periods  = 1
  alarm_actions       = [aws_sns_topic.security.arn]
  dimensions = {
    FunctionName = aws_lambda_function.triage.function_name
  }
}

resource "aws_cloudwatch_composite_alarm" "any" {
  alarm_name = "any"
  alarm_rule = join(" OR ", [
    "ALARM(${aws_cloudwatch_metric_alarm.root_login.alarm_name})",
    "ALARM(${aws_cloudwatch_metric_alarm.errors.alarm_name})",
  ])
  alarm_actions = [aws_sns_topic.security.arn]
}

resource "aws_cloudwatch_dashboard" "audit" {
  dashboard_name = "audit"
  dashboard_body = jsonencode({
    widgets = [{
      type = "metric"
      properties = {
        region  = "ap-northeast-1"
        metrics = [["AWS/Lambda", "Errors", "FunctionName", aws_lambda_function.triage.function_name]]
      }
    }]
  })
}

resource "aws_sns_topic" "security" {
  name = "security"
}

resource "aws_guardduty_detector" "main" {
  enable = true
}

variable "scan_tags" {
  type    = string
  default = "ENABLED"
}

resource "aws_guardduty_malware_protection_plan" "audit" {
  role = aws_iam_role.this["malware-protection-plan.guardduty"].arn
  protected_resource {
    s3_bucket {
      bucket_name = aws_s3_bucket.audit.id
    }
  }
  # The plan JSON leaves out what a block in an argument of this kind refers to.
  actions {
    tagging {
      status = var.scan_tags
    }
  }
}

resource "aws_securityhub_account" "main" {
}

resource "aws_cloudwatch_event_rule" "findings" {
  name = "findings"
  event_pattern = jsonencode({
    source        = ["aws.guardduty"]
    "detail-type" = ["GuardDuty Finding"]
  })
}

resource "aws_cloudwatch_event_target" "findings" {
  rule = aws_cloudwatch_event_rule.findings.name
  arn  = aws_lambda_function.triage.arn
}

resource "aws_lambda_function" "triage" {
  function_name = "triage"
  role          = aws_iam_role.this["lambda"].arn
  runtime       = "python3.14"
  handler       = "index.handler"
  filename      = "function.zip"

  logging_config {
    log_format = "JSON"
    log_group  = aws_cloudwatch_log_group.triage.name
  }
}

resource "aws_cloudwatch_log_group" "triage" {
  name = "triage"
}

resource "aws_cloudwatch_log_subscription_filter" "triage" {
  name            = "triage"
  log_group_name  = aws_cloudwatch_log_group.triage.name
  filter_pattern  = ""
  destination_arn = aws_kinesis_firehose_delivery_stream.logs.arn
  role_arn        = aws_iam_role.this["logs"].arn
}

# SNS writes the deliveries itself, so no resource here names what writes this group.
resource "aws_cloudwatch_log_group" "deliveries" {
  name = "sns/ap-northeast-1/security"
}

resource "aws_cloudwatch_log_subscription_filter" "deliveries" {
  name            = "deliveries"
  log_group_name  = aws_cloudwatch_log_group.deliveries.name
  filter_pattern  = "FAILURE"
  destination_arn = aws_lambda_function.triage.arn
}

resource "aws_kinesis_firehose_delivery_stream" "logs" {
  name        = "logs"
  destination = "extended_s3"

  extended_s3_configuration {
    role_arn   = aws_iam_role.this["firehose"].arn
    bucket_arn = aws_s3_bucket.audit.arn
  }
}

resource "aws_config_configuration_recorder" "main" {
  role_arn = aws_iam_role.this["config"].arn
}

resource "aws_config_delivery_channel" "main" {
  s3_bucket_name = aws_s3_bucket.audit.bucket
  depends_on     = [aws_config_configuration_recorder.main]
}

resource "aws_config_config_rule" "encrypted" {
  name = "encrypted"
  source {
    owner             = "CUSTOM_LAMBDA"
    source_identifier = aws_lambda_function.triage.arn
    source_detail {
      message_type = "ConfigurationItemChangeNotification"
    }
  }
}

resource "aws_synthetics_canary" "site" {
  name                 = "site"
  artifact_s3_location = "s3://${aws_s3_bucket.audit.id}/canary"
  execution_role_arn   = aws_iam_role.this["synthetics"].arn
  handler              = "index.handler"
  runtime_version      = "syn-nodejs-puppeteer-12.0"
  zip_file             = "canary.zip"

  schedule {
    expression = "rate(5 minutes)"
  }
}
