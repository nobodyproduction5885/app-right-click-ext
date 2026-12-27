UPDATE deliveries SET state='claimed',attempts=attempts+1,claim_token=?1,claim_until=?2,updated_at=?3
WHERE id=?4 AND consumer_id=?5 AND state IN('pending','retry') AND next_attempt<=?3;
