# Events between services: buses, rules, streams, pipes, schedules and a workflow. Planned without AWS credentials and never applied.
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
  for_each = toset(["lambda", "states", "scheduler", "pipes", "firehose", "events"])
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["${each.key}.amazonaws.com"]
    }
  }
}

locals {
  functions = {
    intake  = "Checks an upload"
    charge  = "Charges a card"
    notify  = "Tells the customer"
    enrich  = "Adds the customer to an event"
    cleanup = "Deletes old uploads"
  }
}

resource "aws_iam_role" "function" {
  for_each           = local.functions
  name               = "events-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.assume["lambda"].json
}

resource "aws_lambda_function" "this" {
  for_each      = local.functions
  function_name = "events-${each.key}"
  description   = each.value
  role          = aws_iam_role.function[each.key].arn
  runtime       = "python3.14"
  handler       = "index.handler"
  filename      = "function.zip"
}

resource "aws_lambda_function" "projector" {
  function_name = "events-projector"
  role          = aws_iam_role.function["intake"].arn
  runtime       = "python3.14"
  handler       = "index.handler"
  filename      = "function.zip"

  dead_letter_config {
    target_arn = aws_sqs_queue.dead_letter.arn
  }
}

resource "aws_s3_bucket" "uploads" {
  bucket_prefix = "uploads-"
}

resource "aws_s3_bucket_notification" "uploads" {
  bucket      = aws_s3_bucket.uploads.id
  eventbridge = true

  queue {
    queue_arn     = aws_sqs_queue.uploads.arn
    events        = ["s3:ObjectCreated:*"]
    filter_prefix = "incoming/"
  }
}

resource "aws_sqs_queue" "dead_letter" {
  name = "events-dead-letter"
}

resource "aws_sqs_queue" "uploads" {
  name = "events-uploads"
}

resource "aws_sqs_queue_redrive_policy" "uploads" {
  queue_url = aws_sqs_queue.uploads.id
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dead_letter.arn
    maxReceiveCount     = 5
  })
}

resource "aws_lambda_event_source_mapping" "uploads" {
  event_source_arn = aws_sqs_queue.uploads.arn
  function_name    = aws_lambda_function.projector.arn
}

resource "aws_cloudwatch_event_bus" "domain" {
  name = "domain"
}

resource "aws_cloudwatch_event_rule" "order_placed" {
  name           = "order-placed"
  event_bus_name = aws_cloudwatch_event_bus.domain.name
  event_pattern  = jsonencode({ "detail-type" = ["OrderPlaced"] })
}

resource "aws_cloudwatch_event_target" "order_placed" {
  rule           = aws_cloudwatch_event_rule.order_placed.name
  event_bus_name = aws_cloudwatch_event_bus.domain.name
  arn            = aws_sfn_state_machine.checkout.arn
  role_arn       = aws_iam_role.events.arn

  dead_letter_config {
    arn = aws_sqs_queue.dead_letter.arn
  }
}

resource "aws_cloudwatch_event_rule" "uploaded" {
  name = "uploaded"
  event_pattern = jsonencode({
    source        = ["aws.s3"]
    "detail-type" = ["Object Created"]
    detail        = { bucket = { name = [aws_s3_bucket.uploads.bucket] } }
  })
}

resource "aws_cloudwatch_event_target" "uploaded" {
  rule = aws_cloudwatch_event_rule.uploaded.name
  arn  = aws_lambda_function.this["intake"].arn
}

resource "aws_iam_role" "events" {
  name               = "events-rules"
  assume_role_policy = data.aws_iam_policy_document.assume["events"].json
}

resource "aws_iam_role" "workflow" {
  name               = "events-workflow"
  assume_role_policy = data.aws_iam_policy_document.assume["states"].json
}

data "aws_iam_policy_document" "workflow" {
  statement {
    actions   = ["lambda:InvokeFunction"]
    resources = [for name in ["charge", "notify"] : aws_lambda_function.this[name].arn]
  }
  statement {
    actions   = ["sns:Publish"]
    resources = [aws_sns_topic.orders.arn]
  }
}

resource "aws_iam_role_policy" "workflow" {
  role   = aws_iam_role.workflow.id
  policy = data.aws_iam_policy_document.workflow.json
}

resource "aws_sfn_state_machine" "checkout" {
  name     = "checkout"
  role_arn = aws_iam_role.workflow.arn
  definition = jsonencode({
    StartAt = "Charge"
    States = {
      Charge = {
        Type     = "Task"
        Resource = aws_lambda_function.this["charge"].arn
        Next     = "Publish"
      }
      Publish = {
        Type       = "Task"
        Resource   = "arn:aws:states:::sns:publish"
        Parameters = { TopicArn = aws_sns_topic.orders.arn, "Message.$" = "$" }
        End        = true
      }
    }
  })
}

resource "aws_sns_topic" "orders" {
  name = "orders"
}

resource "aws_sns_topic_subscription" "notify" {
  topic_arn = aws_sns_topic.orders.arn
  protocol  = "lambda"
  endpoint  = aws_lambda_function.this["notify"].arn
}

resource "aws_sns_topic_subscription" "audit" {
  topic_arn = aws_sns_topic.orders.arn
  protocol  = "sqs"
  endpoint  = aws_sqs_queue.audit.arn
}

resource "aws_sqs_queue" "audit" {
  name = "events-audit"
}

data "aws_iam_policy_document" "audit" {
  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.audit.arn]
    principals {
      type        = "Service"
      identifiers = ["sns.amazonaws.com"]
    }
    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_sns_topic.orders.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "audit" {
  queue_url = aws_sqs_queue.audit.id
  policy    = data.aws_iam_policy_document.audit.json
}

resource "aws_iam_role" "scheduler" {
  name               = "events-scheduler"
  assume_role_policy = data.aws_iam_policy_document.assume["scheduler"].json
}

resource "aws_scheduler_schedule" "cleanup" {
  name                = "cleanup"
  schedule_expression = "rate(1 day)"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.this["cleanup"].arn
    role_arn = aws_iam_role.scheduler.arn
  }
}

resource "aws_kinesis_stream" "clicks" {
  name             = "clicks"
  retention_period = 48

  stream_mode_details {
    stream_mode = "ON_DEMAND"
  }
}

resource "aws_iam_role" "pipe" {
  name               = "events-pipe"
  assume_role_policy = data.aws_iam_policy_document.assume["pipes"].json
}

resource "aws_pipes_pipe" "clicks" {
  name       = "clicks"
  role_arn   = aws_iam_role.pipe.arn
  source     = aws_kinesis_stream.clicks.arn
  enrichment = aws_lambda_function.this["enrich"].arn
  target     = aws_cloudwatch_event_bus.domain.arn

  source_parameters {
    kinesis_stream_parameters {
      starting_position = "LATEST"
    }
  }
}

resource "aws_iam_role" "firehose" {
  name               = "events-firehose"
  assume_role_policy = data.aws_iam_policy_document.assume["firehose"].json
}

resource "aws_kinesis_firehose_delivery_stream" "clicks" {
  name        = "clicks"
  destination = "extended_s3"

  kinesis_source_configuration {
    kinesis_stream_arn = aws_kinesis_stream.clicks.arn
    role_arn           = aws_iam_role.firehose.arn
  }

  extended_s3_configuration {
    role_arn   = aws_iam_role.firehose.arn
    bucket_arn = aws_s3_bucket.lake.arn
  }
}

resource "aws_s3_bucket" "lake" {
  bucket_prefix = "lake-"
}
