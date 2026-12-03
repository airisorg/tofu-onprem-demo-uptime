# What Nuon passes to Uptime check's module for one customer's install, from the install's inputs. No variable holds a
# secret.

variable "install_id" {
  type        = string
  description = "Nuon's id for this customer's install. It names everything the module makes."

  validation {
    condition     = can(regex("^[a-z0-9]{1,40}$", var.install_id))
    error_message = "install_id must be 1 to 40 lowercase letters and digits, as Nuon makes them."
  }
}

variable "region" {
  type        = string
  description = "The customer's AWS Region, from Nuon's setup stack."
}

variable "check_url" {
  type        = string
  default     = "https://example.com"
  description = "The https address to check. Each check asks it for its page once and follows no redirect."

  # No group repeats and two long runs, so the pattern is quick to check on any value.
  validation {
    condition     = length(var.check_url) <= 1300 && can(regex("^https://[a-z0-9.-]{1,253}(/[A-Za-z0-9._~%/?=&+:,-]{0,1000})?$", var.check_url))
    error_message = "check_url must be an https address, such as https://example.com/health."
  }
}

variable "every_minutes" {
  type        = string
  default     = "5"
  description = "How many minutes between checks: 5, 15 or 60."

  validation {
    condition     = contains(["5", "15", "60"], var.every_minutes)
    error_message = "every_minutes must be 5, 15 or 60."
  }
}

variable "app_version" {
  type        = string
  description = "The Uptime check version to run, such as 1.0.0."

  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+\\.[0-9]+$", var.app_version))
    error_message = "app_version must look like 1.0.0."
  }
}
