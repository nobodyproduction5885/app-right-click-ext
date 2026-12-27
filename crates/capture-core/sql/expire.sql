UPDATE deliveries SET state='retry',claim_token=NULL,claim_until=NULL,error_code='LEASE_EXPIRED',updated_at=?1
WHERE state='claimed' AND claim_until<=?1;
