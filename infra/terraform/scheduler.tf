# Horario de la EC2 (EventBridge Scheduler): se apaga a las 00:30 y se prende a las 15:00, hora de La Paz, todos los
# días. Fuera de ese horario no hay POS, ni despliegues (un deploy con la EC2 apagada falla y avisa por correo).
# La IP no cambia (Elastic IP). El respaldo diario (23:00) y el export a cerebro (00:10) corren antes del apagado.
# Con la EC2 apagada se sigue pagando el disco y la Elastic IP; se deja de pagar el cómputo.

locals {
  ec2_schedule_timezone = "America/La_Paz"
  ec2_stop_cron         = "cron(30 0 * * ? *)" # 00:30
  ec2_start_cron        = "cron(0 15 * * ? *)" # 15:00
}

# Rol que asume el Scheduler: solo puede prender y apagar ESTA instancia.
resource "aws_iam_role" "ec2_scheduler" {
  name = "delycia-pos-ec2-horario"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "scheduler.amazonaws.com" }
      Action    = "sts:AssumeRole"
      Condition = { StringEquals = { "aws:SourceAccount" = var.account_id } }
    }]
  })
}

resource "aws_iam_role_policy" "ec2_scheduler" {
  name = "prender-apagar-pos"
  role = aws_iam_role.ec2_scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ec2:StartInstances", "ec2:StopInstances"]
      Resource = aws_instance.pos.arn
    }]
  })
}

resource "aws_scheduler_schedule" "ec2_stop" {
  name                         = "delycia-pos-apagar"
  description                  = "Apaga la EC2 del POS a las 00:30 (La Paz)."
  schedule_expression          = local.ec2_stop_cron
  schedule_expression_timezone = local.ec2_schedule_timezone
  flexible_time_window { mode = "OFF" }

  target {
    arn      = "arn:aws:scheduler:::aws-sdk:ec2:stopInstances"
    role_arn = aws_iam_role.ec2_scheduler.arn
    input    = jsonencode({ InstanceIds = [aws_instance.pos.id] })
  }
}

resource "aws_scheduler_schedule" "ec2_start" {
  name                         = "delycia-pos-prender"
  description                  = "Prende la EC2 del POS a las 15:00 (La Paz)."
  schedule_expression          = local.ec2_start_cron
  schedule_expression_timezone = local.ec2_schedule_timezone
  flexible_time_window { mode = "OFF" }

  target {
    arn      = "arn:aws:scheduler:::aws-sdk:ec2:startInstances"
    role_arn = aws_iam_role.ec2_scheduler.arn
    input    = jsonencode({ InstanceIds = [aws_instance.pos.id] })
  }
}
