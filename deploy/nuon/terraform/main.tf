# Uptime check as a Terraform module that Nuon runs in the customer's AWS account: a schedule (EventBridge Scheduler),
# one function that checks one https address, and one DynamoDB table of the results. It has no sign-in and no public
# address, so nothing outside the account can make it run. Everything is named for the Nuon install, and every role the
# module makes is held to one permissions boundary that only the install's first deploy may create.

locals {
  name = "uptime-${var.install_id}"
  # The function's own parts, by name, so the boundary below can name them before they exist.
  arn       = "arn:${data.aws_partition.current.partition}"
  where     = "${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}"
  log_group = "/aws/lambda/${local.name}-check"
  keep_days = 30
}

data "aws_partition" "current" {}
data "aws_region" "current" {}
data "aws_caller_identity" "current" {}

# The results, one item per check, keyed by the address and the time. On-demand, with a most-per-second cap well above
# one write a minute. DynamoDB deletes each result 30 days after its check (its TTL). Removing the install deletes the
# table: no backups are kept, so nothing stays behind.
resource "aws_dynamodb_table" "checks" {
  name         = "${local.name}-checks"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "url"
  range_key    = "at"

  attribute {
    name = "url"
    type = "S"
  }
  attribute {
    name = "at"
    type = "S"
  }

  on_demand_throughput {
    max_read_request_units  = 10
    max_write_request_units = 1
  }

  ttl {
    attribute_name = "expires"
    enabled        = true
  }

  # Encrypted with the account's AWS managed key for DynamoDB.
  server_side_encryption {
    enabled = true
  }
}

resource "aws_cloudwatch_log_group" "check" {
  name              = local.log_group
  retention_in_days = 7
}

# The most any role this module makes may do: the function's logs and its writes to its own table, and the schedule's
# run of that one function. Nuon's provision role may create this policy and its deprovision role may delete it, but no
# role may write a new version of it, and the module's roles may be made or changed only with it as their boundary
# (deploy/nuon/permissions/). So a later release cannot widen what the app may do: the change fails instead.
resource "aws_iam_policy" "boundary" {
  name        = "${local.name}-app-boundary"
  description = "Uptime check: the most the app's roles may do in this account"
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Sid = "OwnLogs", Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${local.arn}:logs:${local.where}:log-group:${local.log_group}:*" },
      { Sid = "OwnTable", Effect = "Allow", Action = ["dynamodb:PutItem"], Resource = "${local.arn}:dynamodb:${local.where}:table/${local.name}-checks" },
      { Sid = "RunCheck", Effect = "Allow", Action = ["lambda:InvokeFunction"], Resource = "${local.arn}:lambda:${local.where}:function:${local.name}-check" },
    ]
  })
}

# The function may write its own logs and add items to its own table. Nothing else.
resource "aws_iam_role" "check" {
  name                 = "${local.name}-check"
  description          = "Uptime check: its own logs and its own table"
  permissions_boundary = aws_iam_policy.boundary.arn
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "lambda.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "check" {
  name = "uptime-check"
  role = aws_iam_role.check.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Sid = "OwnLogs", Effect = "Allow", Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = "${aws_cloudwatch_log_group.check.arn}:*" },
      { Sid = "OwnTable", Effect = "Allow", Action = ["dynamodb:PutItem"], Resource = aws_dynamodb_table.checks.arn },
    ]
  })
}

resource "aws_lambda_function" "check" {
  function_name = "${local.name}-check"
  description   = "Uptime check"
  role          = aws_iam_role.check.arn
  runtime       = "nodejs22.x"
  architectures = ["arm64"]
  handler       = "index.handler"
  # Committed, not made here: Nuon plans and applies in separate jobs, so a zip made during the plan may be gone by
  # the apply. `npm run build` remakes it from ../../../app/check.js, and a test fails if it is out of date.
  filename         = "${path.module}/check.zip"
  source_code_hash = filebase64sha256("${path.module}/check.zip")
  memory_size      = 128
  timeout          = 15

  logging_config {
    log_format            = "JSON"
    application_log_level = "INFO"
    system_log_level      = "WARN"
    log_group             = aws_cloudwatch_log_group.check.name
  }

  # AWS_REGION is not here: Lambda sets it for every function.
  environment {
    variables = {
      CHECK_URL   = var.check_url
      TABLE_NAME  = aws_dynamodb_table.checks.name
      APP_VERSION = var.app_version
      KEEP_DAYS   = tostring(local.keep_days)
    }
  }

  # The log group first, so Lambda never makes one without a retention period.
  depends_on = [aws_cloudwatch_log_group.check, aws_iam_role_policy.check]
}

# The role the schedule runs the function with, for this account's schedules only (AWS's guard against a confused
# deputy). It may run this function and nothing else.
resource "aws_iam_role" "schedule" {
  name                 = "${local.name}-schedule"
  description          = "Uptime check: lets its schedule run its function"
  permissions_boundary = aws_iam_policy.boundary.arn
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "schedule" {
  name = "run-check"
  role = aws_iam_role.schedule.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Sid = "RunCheck", Effect = "Allow", Action = ["lambda:InvokeFunction"], Resource = aws_lambda_function.check.arn },
    ]
  })
}

# Runs the check every few minutes. A missed check is not tried again: the next one comes within the hour at most.
resource "aws_scheduler_schedule" "check" {
  name                = "${local.name}-check"
  description         = "Runs the uptime check"
  schedule_expression = "rate(${var.every_minutes} minutes)"
  state               = "ENABLED"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.check.arn
    role_arn = aws_iam_role.schedule.arn

    retry_policy {
      maximum_retry_attempts = 0
    }
  }
}
