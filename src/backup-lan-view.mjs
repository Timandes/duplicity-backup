export function scanInputView(job,draft){
 return job&&['discovering','scanning','stopping'].includes(job.status)?{cidr:job.cidr,port:String(job.port)}:draft;
}
