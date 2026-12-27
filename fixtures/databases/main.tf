# Databases in a network: a cluster behind a proxy, a cache, a search domain and files. Planned without AWS credentials and never applied.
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

locals {
  zones = ["ap-northeast-1a", "ap-northeast-1c"]
}

resource "aws_vpc" "data" {
  cidr_block = "10.1.0.0/16"
}

resource "aws_subnet" "data" {
  for_each          = { for index, zone in local.zones : zone => index }
  vpc_id            = aws_vpc.data.id
  availability_zone = each.key
  cidr_block        = cidrsubnet(aws_vpc.data.cidr_block, 8, each.value)
}

resource "aws_db_subnet_group" "data" {
  name       = "data"
  subnet_ids = [for subnet in aws_subnet.data : subnet.id]
}

resource "aws_elasticache_subnet_group" "data" {
  name       = "data"
  subnet_ids = values(aws_subnet.data)[*].id
}

resource "aws_security_group" "app" {
  name   = "app"
  vpc_id = aws_vpc.data.id
}

resource "aws_security_group" "data" {
  for_each = toset(["proxy", "aurora", "cache", "search", "files"])
  name     = each.key
  vpc_id   = aws_vpc.data.id
}

resource "aws_security_group" "aurora" {
  name   = "aurora-main"
  vpc_id = aws_vpc.data.id
}

resource "aws_security_group" "proxy" {
  name   = "proxy-main"
  vpc_id = aws_vpc.data.id

  egress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.aurora.id]
  }
}

resource "aws_security_group_rule" "proxy_from_app" {
  type                     = "ingress"
  from_port                = 5432
  to_port                  = 5432
  protocol                 = "tcp"
  security_group_id        = aws_security_group.proxy.id
  source_security_group_id = aws_security_group.app.id
}

resource "aws_vpc_security_group_ingress_rule" "cache_from_app" {
  security_group_id            = aws_security_group.data["cache"].id
  referenced_security_group_id = aws_security_group.app.id
  from_port                    = 6379
  to_port                      = 6379
  ip_protocol                  = "tcp"
}

resource "aws_kms_key" "data" {
  description = "Databases"
}

resource "aws_kms_alias" "data" {
  name          = "alias/data"
  target_key_id = aws_kms_key.data.key_id
}

resource "aws_secretsmanager_secret" "aurora" {
  name       = "aurora"
  kms_key_id = aws_kms_key.data.arn
}

resource "aws_secretsmanager_secret_version" "aurora" {
  secret_id     = aws_secretsmanager_secret.aurora.id
  secret_string = "SECRET-VALUE-IN-THE-PLAN"
}

resource "aws_secretsmanager_secret_rotation" "aurora" {
  secret_id           = aws_secretsmanager_secret.aurora.id
  rotation_lambda_arn = aws_lambda_function.rotate.arn

  rotation_rules {
    automatically_after_days = 30
  }
}

resource "aws_rds_cluster_parameter_group" "aurora" {
  name   = "aurora"
  family = "aurora-postgresql17"
}

resource "aws_rds_cluster" "aurora" {
  cluster_identifier              = "aurora"
  engine                          = "aurora-postgresql"
  master_username                 = "root"
  master_password                 = aws_secretsmanager_secret_version.aurora.secret_string
  db_subnet_group_name            = aws_db_subnet_group.data.name
  db_cluster_parameter_group_name = aws_rds_cluster_parameter_group.aurora.name
  vpc_security_group_ids          = [aws_security_group.aurora.id]
  storage_encrypted               = true
  kms_key_id                      = aws_kms_key.data.arn
  skip_final_snapshot             = true
}

resource "aws_rds_cluster_instance" "aurora" {
  count              = 2
  cluster_identifier = aws_rds_cluster.aurora.id
  engine             = aws_rds_cluster.aurora.engine
  instance_class     = "db.r8g.large"
}

data "aws_iam_policy_document" "assume" {
  for_each = toset(["rds", "lambda"])
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["${each.key}.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "proxy" {
  name               = "proxy"
  assume_role_policy = data.aws_iam_policy_document.assume["rds"].json

  inline_policy {
    name = "secret"
    policy = jsonencode({
      Version = "2012-10-17"
      Statement = [{
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.aurora.arn
      }]
    })
  }
}

resource "aws_db_proxy" "aurora" {
  name                   = "aurora"
  engine_family          = "POSTGRESQL"
  role_arn               = aws_iam_role.proxy.arn
  vpc_subnet_ids         = values(aws_subnet.data)[*].id
  vpc_security_group_ids = [aws_security_group.proxy.id]

  auth {
    auth_scheme = "SECRETS"
    secret_arn  = aws_secretsmanager_secret.aurora.arn
  }
}

resource "aws_db_proxy_default_target_group" "aurora" {
  db_proxy_name = aws_db_proxy.aurora.name
}

resource "aws_db_proxy_target" "aurora" {
  db_proxy_name         = aws_db_proxy.aurora.name
  target_group_name     = aws_db_proxy_default_target_group.aurora.name
  db_cluster_identifier = aws_rds_cluster.aurora.id
}

resource "aws_db_instance" "legacy" {
  identifier             = "legacy"
  engine                 = "mysql"
  instance_class         = "db.t4g.medium"
  allocated_storage      = 20
  username               = "root"
  password               = "PASSWORD-IN-THE-PLAN"
  db_subnet_group_name   = aws_db_subnet_group.data.name
  vpc_security_group_ids = [aws_security_group.aurora.id]
  skip_final_snapshot    = true
}

resource "aws_db_instance" "legacy_replica" {
  identifier          = "legacy-replica"
  instance_class      = "db.t4g.medium"
  replicate_source_db = aws_db_instance.legacy.identifier
  skip_final_snapshot = true
}

resource "aws_sns_topic" "database_events" {
  name = "database-events"
}

resource "aws_db_event_subscription" "legacy" {
  name        = "legacy"
  sns_topic   = aws_sns_topic.database_events.arn
  source_type = "db-instance"
  source_ids  = [aws_db_instance.legacy.identifier]
}

resource "aws_elasticache_replication_group" "sessions" {
  replication_group_id = "sessions"
  description          = "Sessions"
  engine               = "valkey"
  node_type            = "cache.t4g.small"
  num_cache_clusters   = 2
  subnet_group_name    = aws_elasticache_subnet_group.data.name
  security_group_ids   = [aws_security_group.data["cache"].id]
}

resource "aws_opensearch_domain" "products" {
  domain_name = "products"

  cluster_config {
    instance_type = "t3.small.search"
  }

  vpc_options {
    subnet_ids         = [aws_subnet.data[local.zones[0]].id]
    security_group_ids = [aws_security_group.data["search"].id]
  }
}

resource "aws_efs_file_system" "shared" {
  kms_key_id = aws_kms_key.data.arn
  encrypted  = true
}

resource "aws_efs_mount_target" "shared" {
  for_each        = aws_subnet.data
  file_system_id  = aws_efs_file_system.shared.id
  subnet_id       = each.value.id
  security_groups = [aws_security_group.data["files"].id]
}

resource "aws_efs_access_point" "shared" {
  file_system_id = aws_efs_file_system.shared.id
}

resource "aws_fsx_ontap_file_system" "documents" {
  storage_capacity    = 1024
  throughput_capacity = 128
  deployment_type     = "SINGLE_AZ_1"
  subnet_ids          = [aws_subnet.data[local.zones[0]].id]
  preferred_subnet_id = aws_subnet.data[local.zones[0]].id
  security_group_ids  = [aws_security_group.data["files"].id]
  kms_key_id          = aws_kms_key.data.arn
}

resource "aws_fsx_ontap_storage_virtual_machine" "documents" {
  name           = "documents"
  file_system_id = aws_fsx_ontap_file_system.documents.id
}

resource "aws_fsx_ontap_volume" "documents" {
  name                       = "documents"
  junction_path              = "/documents"
  size_in_megabytes          = 1024
  storage_efficiency_enabled = true
  storage_virtual_machine_id = aws_fsx_ontap_storage_virtual_machine.documents.id
}

resource "aws_fsx_s3_access_point_attachment" "documents" {
  name = "documents"
  type = "ONTAP"

  ontap_configuration {
    volume_id = aws_fsx_ontap_volume.documents.id

    file_system_identity {
      type = "UNIX"

      unix_user {
        name = "documents"
      }
    }
  }
}

resource "aws_fsx_lustre_file_system" "training" {
  deployment_type             = "PERSISTENT_2"
  storage_capacity            = 1200
  per_unit_storage_throughput = 125
  subnet_ids                  = [aws_subnet.data[local.zones[0]].id]
  security_group_ids          = [aws_security_group.data["files"].id]
}

resource "aws_fsx_data_repository_association" "training" {
  file_system_id       = aws_fsx_lustre_file_system.training.id
  data_repository_path = "s3://tf-likec4-training"
  file_system_path     = "/training"
}

resource "aws_fsx_openzfs_file_system" "home" {
  deployment_type     = "SINGLE_AZ_1"
  storage_capacity    = 64
  throughput_capacity = 64
  subnet_ids          = [aws_subnet.data[local.zones[0]].id]
  security_group_ids  = [aws_security_group.data["files"].id]
}

resource "aws_fsx_openzfs_volume" "users" {
  name             = "users"
  parent_volume_id = aws_fsx_openzfs_file_system.home.root_volume_id
}

resource "aws_fsx_openzfs_volume" "user" {
  for_each         = toset(["alice", "bob"])
  name             = each.key
  parent_volume_id = aws_fsx_openzfs_volume.users.id
}

resource "aws_fsx_openzfs_snapshot" "home" {
  name      = "home"
  volume_id = aws_fsx_openzfs_file_system.home.root_volume_id
}

resource "aws_fsx_openzfs_snapshot" "users" {
  name      = "users"
  volume_id = aws_fsx_openzfs_volume.users.id
}

resource "aws_fsx_s3_access_point_attachment" "user" {
  for_each = aws_fsx_openzfs_volume.user
  name     = each.key
  type     = "OPENZFS"

  openzfs_configuration {
    volume_id = each.value.id

    file_system_identity {
      type = "POSIX"

      posix_user {
        uid = 1001
        gid = 1001
      }
    }
  }
}

resource "aws_iam_role" "function" {
  name               = "data-function"
  assume_role_policy = data.aws_iam_policy_document.assume["lambda"].json
}

data "aws_iam_policy_document" "function" {
  statement {
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue"]
    resources = [aws_secretsmanager_secret.aurora.arn]
  }
  statement {
    actions   = ["rds-db:connect"]
    resources = ["*"]
  }
  statement {
    actions   = ["es:ESHttpGet"]
    resources = ["${aws_opensearch_domain.products.arn}/*"]
  }
}

resource "aws_iam_policy" "function" {
  name   = "data-function"
  policy = data.aws_iam_policy_document.function.json
}

resource "aws_iam_role_policy_attachment" "function" {
  role       = aws_iam_role.function.name
  policy_arn = aws_iam_policy.function.arn
}

resource "aws_lambda_function" "rotate" {
  function_name = "rotate"
  role          = aws_iam_role.function.arn
  runtime       = "python3.14"
  handler       = "index.handler"
  filename      = "function.zip"

  vpc_config {
    subnet_ids         = values(aws_subnet.data)[*].id
    security_group_ids = [aws_security_group.app.id]
  }

  file_system_config {
    arn              = aws_efs_access_point.shared.arn
    local_mount_path = "/mnt/shared"
  }

  environment {
    variables = {
      PROXY = aws_db_proxy.aurora.endpoint
      CACHE = aws_elasticache_replication_group.sessions.primary_endpoint_address
    }
  }
}
