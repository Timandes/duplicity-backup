#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <limits.h>
#include <pwd.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

/* Setuid only for changing to a NAS user. No file is opened while privileged,
 * no arbitrary path/environment/command is accepted, and nothing is written. */
static int directory(int parent, const char *name) {
    int fd = openat(parent, name, O_PATH | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    return fd;
}
static int home_directory(const char *home) {
    if (!home || home[0] != '/' || home[1] == '\0' || strlen(home) >= PATH_MAX) return -1;
    char copy[PATH_MAX];strcpy(copy,home);int fd=directory(AT_FDCWD,"/");
    char *part=copy+1,*next;
    do {
        next=strchr(part,'/');if(next)*next='\0';
        if(!*part||!strcmp(part,".")||!strcmp(part,"..")){close(fd);return -1;}
        for(char *p=part;*p;p++)if((unsigned char)*p<32||*p==127){close(fd);return -1;}
        int child=directory(fd,part);close(fd);if(child<0)return -1;fd=child;
        part=next?next+1:NULL;
    }while(part);
    return fd;
}
static int config_file(int home, int legacy) {
    if(home<0){errno=EACCES;return -1;}
    int parent=dup(home);
    if(!legacy){int next=directory(parent,".config");close(parent);if(next<0)return -1;parent=directory(next,"rclone");close(next);if(parent<0)return -1;}
    int fd=openat(parent,legacy?".rclone.conf":"rclone.conf",O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);int saved=errno;close(parent);errno=saved;return fd;
}
static int state(int fd,uid_t uid,struct stat *s) {
    if(fd<0)return errno==ENOENT?2:(errno==ELOOP||errno==ENOTDIR?20:13);
    if(fstat(fd,s)||!S_ISREG(s->st_mode)||s->st_nlink!=1||s->st_uid!=uid)return 20;
    return s->st_size>65536?27:0;
}
static void json_string(const char *s){putchar('"');for(;*s;s++){unsigned char c=(unsigned char)*s;if(c=='"'||c=='\\')putchar('\\');if(c<32||c==127)printf("\\u%04x",c);else putchar(c);}putchar('"');}
int main(int argc,char **argv){
    struct rlimit no_core={0,0};setrlimit(RLIMIT_CORE,&no_core);prctl(PR_SET_DUMPABLE,0);alarm(4);
    if(argc<3||argc>4||(!strcmp(argv[1],"inspect")?argc!=3:strcmp(argv[1],"read")||argc!=4))return 64;
    if(!argv[2][0]||argv[2][0]=='0')return 64;
    for(char *p=argv[2];*p;p++)if(*p<'0'||*p>'9')return 64;
    char *end;unsigned long number=strtoul(argv[2],&end,10);
    if(*end||number<1000||number>=65534)return 64;
    struct passwd *app=getpwnam("duplicity-backup");if(!app||getuid()!=app->pw_uid||geteuid()!=0)return 69;
    uid_t app_uid=app->pw_uid;
    struct passwd *pw=getpwuid((uid_t)number);if(!pw||pw->pw_uid==app_uid)return 69;
    char *name=strdup(pw->pw_name),*home=strdup(pw->pw_dir);uid_t uid=pw->pw_uid;gid_t gid=pw->pw_gid;
    if(!name||!home||initgroups(name,gid)||setresgid(gid,gid,gid)||setresuid(uid,uid,uid)||getuid()!=uid||geteuid()!=uid)return 69;
    clearenv();prctl(PR_SET_DUMPABLE,0);prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0);
    for(int fd=3;fd<1024;fd++)close(fd);
    int anchor=home_directory(home);
    if(!strcmp(argv[1],"inspect")){
        printf("{\"home\":");json_string(home);printf(",\"sources\":[");
        for(int legacy=0;legacy<2;legacy++){
            int fd=config_file(anchor,legacy);struct stat st;int code=state(fd,uid,&st);if(fd>=0)close(fd);
            if(legacy)putchar(',');
            printf("{\"id\":\"%s\",\"path\":",legacy?"legacy":"standard");
            char full[PATH_MAX+40];snprintf(full,sizeof(full),"%s/%s",home,legacy?".rclone.conf":".config/rclone/rclone.conf");json_string(full);printf(",\"state\":%d}",code);
        }
        printf("]}\n");if(anchor>=0)close(anchor);return 0;
    }
    if(strcmp(argv[3],"standard")&&strcmp(argv[3],"legacy"))return 64;
    int fd=config_file(anchor,!strcmp(argv[3],"legacy"));struct stat before,after;int code=state(fd,uid,&before);if(code)return code;
    unsigned char data[65537];size_t used=0;ssize_t n;
    while(used<sizeof(data)&&(n=read(fd,data+used,sizeof(data)-used))>0)used+=(size_t)n;
    if(used>65536)return 27;
    if(n<0||fstat(fd,&after)||(off_t)used!=before.st_size||before.st_dev!=after.st_dev||before.st_ino!=after.st_ino||before.st_size!=after.st_size||before.st_mtim.tv_sec!=after.st_mtim.tv_sec||before.st_mtim.tv_nsec!=after.st_mtim.tv_nsec||before.st_ctim.tv_sec!=after.st_ctim.tv_sec||before.st_ctim.tv_nsec!=after.st_ctim.tv_nsec)return 20;
    close(fd);if(anchor>=0)close(anchor);
    if(fwrite(data,1,used,stdout)!=used||fflush(stdout))return 1;
    return 0;
}
