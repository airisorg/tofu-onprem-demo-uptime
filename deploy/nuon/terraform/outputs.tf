# What Uptime check's module reports back through Nuon. Nuon keeps outputs where the vendor can read them, so no output
# holds a result: ids and names only.

output "checks_table" {
  description = "The table of results: open it in the DynamoDB console to see each check."
  value       = aws_dynamodb_table.checks.name
}

output "check_url" {
  description = "The address this install checks."
  value       = var.check_url
}

output "version" {
  description = "The Uptime check version this install runs."
  value       = var.app_version
}

output "region" {
  description = "The AWS Region this install runs in."
  value       = var.region
}

# What this module runs in the customer's account, named with CloudFormation's type names, which AWS's console and
# most tools know. Ids and names only.
output "resources_json" {
  description = "The resources this module runs, as a JSON list of { type, id }."
  value = jsonencode([
    { type = "AWS::DynamoDB::Table", id = aws_dynamodb_table.checks.name },
    { type = "AWS::Logs::LogGroup", id = aws_cloudwatch_log_group.check.name },
    { type = "AWS::IAM::ManagedPolicy", id = aws_iam_policy.boundary.name },
    { type = "AWS::IAM::Role", id = aws_iam_role.check.name },
    { type = "AWS::Lambda::Function", id = aws_lambda_function.check.function_name },
    { type = "AWS::IAM::Role", id = aws_iam_role.schedule.name },
    { type = "AWS::Scheduler::Schedule", id = aws_scheduler_schedule.check.name },
  ])
}
