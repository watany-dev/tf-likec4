# An agent with a knowledge base, a GraphQL API and a vector index. Planned without AWS credentials and never applied.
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
  for_each = toset(["lambda", "bedrock", "appsync"])
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["${each.key}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  for_each           = data.aws_iam_policy_document.assume
  name               = "assistant-${each.key}"
  assume_role_policy = each.value.json
}

resource "aws_s3_bucket" "documents" {
  bucket_prefix = "documents-"
}

resource "aws_opensearchserverless_collection" "vectors" {
  name = "vectors"
  type = "VECTORSEARCH"
}

resource "aws_opensearchserverless_security_policy" "vectors" {
  name = "vectors"
  type = "encryption"
  policy = jsonencode({
    Rules       = [{ ResourceType = "collection", Resource = ["collection/vectors"] }]
    AWSOwnedKey = true
  })
}

resource "aws_bedrockagent_knowledge_base" "documents" {
  name     = "documents"
  role_arn = aws_iam_role.this["bedrock"].arn

  knowledge_base_configuration {
    type = "VECTOR"
    vector_knowledge_base_configuration {
      embedding_model_arn = "arn:aws:bedrock:ap-northeast-1::foundation-model/amazon.titan-embed-text-v2:0"
    }
  }

  storage_configuration {
    type = "OPENSEARCH_SERVERLESS"
    opensearch_serverless_configuration {
      collection_arn    = aws_opensearchserverless_collection.vectors.arn
      vector_index_name = "documents"
      field_mapping {
        metadata_field = "metadata"
        text_field     = "text"
        vector_field   = "vector"
      }
    }
  }
}

resource "aws_bedrockagent_data_source" "documents" {
  name              = "documents"
  knowledge_base_id = aws_bedrockagent_knowledge_base.documents.id

  data_source_configuration {
    type = "S3"
    s3_configuration {
      bucket_arn = aws_s3_bucket.documents.arn
    }
  }
}

resource "aws_bedrockagent_agent" "assistant" {
  agent_name              = "assistant"
  agent_resource_role_arn = aws_iam_role.this["bedrock"].arn
  foundation_model        = "anthropic.claude-sonnet-4-5-20250929-v1:0"
  instruction             = "Answer questions about the documents of the customer, and say so when they have no answer."

  prompt_override_configuration = [{
    override_lambda = aws_lambda_function.parser.arn
    prompt_configurations = [{
      base_prompt_template = "$instruction$ $question$ $agent_scratchpad$"
      inference_configuration = [{
        max_length     = 2048
        stop_sequences = ["</answer>"]
        temperature    = 0
        top_k          = 250
        top_p          = 1
      }]
      parser_mode          = "OVERRIDDEN"
      prompt_creation_mode = "OVERRIDDEN"
      prompt_state         = "ENABLED"
      prompt_type          = "ORCHESTRATION"
    }]
  }]
}

resource "aws_bedrockagent_agent_knowledge_base_association" "documents" {
  agent_id             = aws_bedrockagent_agent.assistant.id
  knowledge_base_id    = aws_bedrockagent_knowledge_base.documents.id
  description          = "The documents of the customer"
  knowledge_base_state = "ENABLED"
}

resource "aws_bedrockagent_agent_action_group" "orders" {
  action_group_name = "orders"
  agent_id          = aws_bedrockagent_agent.assistant.id
  agent_version     = "DRAFT"

  action_group_executor {
    lambda = aws_lambda_function.orders.arn
  }

  function_schema {
    member_functions {
      functions {
        name = "list_orders"
      }
    }
  }
}

resource "aws_lambda_function" "orders" {
  function_name = "assistant-orders"
  role          = aws_iam_role.this["lambda"].arn
  runtime       = "python3.14"
  handler       = "index.handler"
  filename      = "function.zip"
}

resource "aws_iam_role" "parser" {
  name               = "assistant-parser"
  assume_role_policy = data.aws_iam_policy_document.assume["lambda"].json
}

resource "aws_lambda_function" "parser" {
  function_name = "assistant-parser"
  role          = aws_iam_role.parser.arn
  runtime       = "python3.14"
  handler       = "index.handler"
  filename      = "function.zip"
}

resource "aws_lambda_function" "chat" {
  function_name = "assistant-chat"
  role          = aws_iam_role.this["lambda"].arn
  runtime       = "python3.14"
  handler       = "index.handler"
  filename      = "function.zip"
}

data "aws_iam_policy_document" "function" {
  statement {
    actions   = ["dynamodb:Query", "dynamodb:PutItem"]
    resources = [aws_dynamodb_table.conversations.arn, "${aws_dynamodb_table.conversations.arn}/index/*"]
  }
}

resource "aws_iam_role_policy" "function" {
  role   = aws_iam_role.this["lambda"].id
  policy = data.aws_iam_policy_document.function.json
}

resource "aws_dynamodb_table" "conversations" {
  name         = "conversations"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "id"

  attribute {
    name = "id"
    type = "S"
  }
}

resource "aws_cognito_user_pool" "users" {
  name = "users"
}

resource "aws_appsync_graphql_api" "chat" {
  name                = "chat"
  authentication_type = "AMAZON_COGNITO_USER_POOLS"
  schema              = "type Query { chat(id: ID!): String }"

  user_pool_config {
    user_pool_id   = aws_cognito_user_pool.users.id
    default_action = "ALLOW"
  }
}

resource "aws_appsync_datasource" "chat" {
  api_id           = aws_appsync_graphql_api.chat.id
  name             = "chat"
  type             = "AWS_LAMBDA"
  service_role_arn = aws_iam_role.this["appsync"].arn

  lambda_config {
    function_arn = aws_lambda_function.chat.arn
  }
}

resource "aws_appsync_datasource" "conversations" {
  api_id           = aws_appsync_graphql_api.chat.id
  name             = "conversations"
  type             = "AMAZON_DYNAMODB"
  service_role_arn = aws_iam_role.this["appsync"].arn

  dynamodb_config {
    table_name = aws_dynamodb_table.conversations.name
  }
}

resource "aws_appsync_resolver" "chat" {
  api_id      = aws_appsync_graphql_api.chat.id
  type        = "Query"
  field       = "chat"
  data_source = aws_appsync_datasource.chat.name

  request_template  = "{}"
  response_template = "$util.toJson($ctx.result)"
}
