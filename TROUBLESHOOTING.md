# Troubleshooting

- For a public 404 on dashboard or API paths, check whether the setup page is active. The application console is currently reached through the port 8008 SSH tunnel.
- For a local gateway error, check docker compose ps, gateway logs and the Nginx error log. Test the gateway on port 3000 and the proxy on port 8008 separately.
- For a newly observed host proxy failure, check the already enabled httpd_can_network_connect boolean and inspect ausearch output for AVC denials. Preserve enforcing SELinux.
- For renewal failure, check the domain's A and AAAA records, the HTTP-01 webroot, TCP 80 reachability and journalctl -u certbot-renew.service.
- For a disk or memory check failure, consult journalctl -u flashapi-health.service, df -h, free -h and docker stats --no-stream. Reduce workload before changing resource limits.
- For a billing discrepancy, preserve the request ID and provider receipt, stop settlement of the affected order and reconcile the merchant statement and usage records before applying corrections.
