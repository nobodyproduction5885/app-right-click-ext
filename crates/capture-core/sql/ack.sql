UPDATE deliveries SET state='delivered',result_ref=?1,error_code=NULL,claim_token=NULL,claim_until=NULL,updated_at=?2
WHERE id=?3 AND consumer_id=?4 AND state='claimed' AND claim_token=?5 AND claim_until>?2;
