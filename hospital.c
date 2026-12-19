#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <limits.h>

#define MAX_ITEMS 100
#define MAX_NODES 20
#define INF 999999

/* ---------- Utility: Print JSON-escaped string ---------- */
void print_json_str(const char *s) {
    putchar('"');
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"') printf("\\\"");
        else if (c == '\\') printf("\\\\");
        else if (c == '\b') printf("\\b");
        else if (c == '\f') printf("\\f");
        else if (c == '\n') printf("\\n");
        else if (c == '\r') printf("\\r");
        else if (c == '\t') printf("\\t");
        else if (c >= 0x20) putchar(c);
    }
    putchar('"');
}

/* ---------- Utility: Print JSON array of ints ---------- */
void print_int_array(int arr[], int n) {
    printf("[");
    for (int i = 0; i < n; i++) {
        printf("%d%s", arr[i], (i < n - 1) ? "," : "");
    }
    printf("]");
}

/* ---------- 1. Emergency Queue (Min-Heap) ---------- */
typedef struct {
    int priority;
    char name[64];
} HeapNode;

void run_heap(int argc, char *argv[]) {
    /* Usage: hospital heap <op> <csv_priorities:names> [new_prio] [new_name] */
    /* Format of list: "3:Alice,1:Bob,5:Charlie" */
    HeapNode heap[MAX_ITEMS];
    int n = 0;
    if (argc >= 4 && strlen(argv[3]) > 0) {
        char buf[2048];
        strncpy(buf, argv[3], sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        char *tok = strtok(buf, ",");
        while (tok && n < MAX_ITEMS) {
            char *colon = strchr(tok, ':');
            if (colon) {
                *colon = '\0';
                heap[n].priority = atoi(tok);
                strncpy(heap[n].name, colon + 1, 63);
                heap[n].name[63] = '\0';
                n++;
            }
            tok = strtok(NULL, ",");
        }
    }

    const char *op = (argc >= 3) ? argv[2] : "list";
    printf("{\"steps\":[");
    int first_step = 1;

    if (strcmp(op, "push") == 0 && argc >= 6) {
        if (n < MAX_ITEMS) {
            int prio = atoi(argv[4]);
            const char *name = argv[5];
            heap[n].priority = prio;
            strncpy(heap[n].name, name, 63);
            heap[n].name[63] = '\0';
            int idx = n++;
            if (!first_step) printf(",");
            printf("\"Inserted (%d: ", prio);
            for (const char *p = heap[idx].name; *p; p++) {
                if (*p != '"' && *p != '\\' && (unsigned char)*p >= 0x20) putchar(*p);
            }
            printf(") at index %d\"", idx);
            first_step = 0;

            while (idx > 0) {
                int parent = (idx - 1) / 2;
                if (heap[parent].priority > heap[idx].priority) {
                    HeapNode tmp = heap[parent];
                    heap[parent] = heap[idx];
                    heap[idx] = tmp;
                    if (!first_step) printf(",");
                    printf("\"Swapped index %d with parent %d\"", idx, parent);
                    first_step = 0;
                    idx = parent;
                } else {
                    break;
                }
            }
        } else {
            printf("\"Emergency queue full (max %d)\"", MAX_ITEMS);
        }
    } else if (strcmp(op, "pop") == 0 && n > 0) {
        HeapNode minNode = heap[0];
        if (!first_step) printf(",");
        printf("\"Removed highest-priority emergency: (%d: %s)\"", minNode.priority, minNode.name);
        first_step = 0;
        heap[0] = heap[--n];
        int idx = 0;
        while (1) {
            int left = 2 * idx + 1, right = 2 * idx + 2, smallest = idx;
            if (left < n && heap[left].priority < heap[smallest].priority) smallest = left;
            if (right < n && heap[right].priority < heap[smallest].priority) smallest = right;
            if (smallest != idx) {
                HeapNode tmp = heap[idx];
                heap[idx] = heap[smallest];
                heap[smallest] = tmp;
                if (!first_step) printf(",");
                printf("\"Heapify-down: swapped index %d with %d\"", idx, smallest);
                idx = smallest;
            } else {
                break;
            }
        }
    } else {
        printf("\"Listed %d emergency patients in min-heap\"", n);
    }

    printf("],\"result\":[");
    for (int i = 0; i < n; i++) {
        printf("{\"priority\":%d,\"name\":", heap[i].priority);
        print_json_str(heap[i].name);
        printf("}%s", (i < n - 1) ? "," : "");
    }
    printf("]}\n");
}

/* ---------- 2. OPD Token Queue (Linked List Queue) ---------- */
typedef struct QNode {
    int token;
    char name[64];
    struct QNode *next;
} QNode;

void run_queue(int argc, char *argv[]) {
    /* Usage: hospital queue <op> <csv_tokens:names> [new_token] [new_name] */
    QNode *front = NULL, *rear = NULL;
    if (argc >= 4 && strlen(argv[3]) > 0) {
        char buf[2048];
        strncpy(buf, argv[3], sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        char *tok = strtok(buf, ",");
        while (tok) {
            char *colon = strchr(tok, ':');
            if (colon) {
                *colon = '\0';
                QNode *node = (QNode *)malloc(sizeof(QNode));
                node->token = atoi(tok);
                strncpy(node->name, colon + 1, 63);
                node->name[63] = '\0';
                node->next = NULL;
                if (!rear) front = rear = node;
                else { rear->next = node; rear = node; }
            }
            tok = strtok(NULL, ",");
        }
    }

    const char *op = (argc >= 3) ? argv[2] : "list";
    printf("{\"steps\":[");
    if (strcmp(op, "enqueue") == 0 && argc >= 6) {
        QNode *node = (QNode *)malloc(sizeof(QNode));
        node->token = atoi(argv[4]);
        strncpy(node->name, argv[5], 63);
        node->name[63] = '\0';
        node->next = NULL;
        if (!rear) front = rear = node;
        else { rear->next = node; rear = node; }
        printf("\"Enqueued Token #%d (%s) at rear of linked-list queue\"", node->token, node->name);
    } else if (strcmp(op, "dequeue") == 0 && front != NULL) {
        QNode *tmp = front;
        printf("\"Dequeued Token #%d (%s) from front of linked-list queue\"", tmp->token, tmp->name);
        front = front->next;
        if (!front) rear = NULL;
        free(tmp);
    } else {
        printf("\"Traversed OPD linked-list queue\"");
    }

    printf("],\"result\":[");
    QNode *curr = front;
    int first = 1;
    while (curr) {
        if (!first) printf(",");
        printf("{\"token\":%d,\"name\":", curr->token);
        print_json_str(curr->name);
        printf("}");
        first = 0;
        QNode *next = curr->next;
        free(curr);
        curr = next;
    }
    printf("]}\n");
}

/* ---------- 3. Sorting with Steps (Bubble Sort) ---------- */
void run_sort(int argc, char *argv[]) {
    int arr[MAX_ITEMS], n = 0;
    if (argc >= 3) {
        char buf[1024];
        strncpy(buf, argv[2], sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        char *tok = strtok(buf, ",");
        while (tok && n < MAX_ITEMS) {
            arr[n++] = atoi(tok);
            tok = strtok(NULL, ",");
        }
    }

    printf("{\"steps\":[");
    int first_step = 1;
    for (int i = 0; i < n - 1; i++) {
        for (int j = 0; j < n - i - 1; j++) {
            if (arr[j] > arr[j + 1]) {
                int tmp = arr[j];
                arr[j] = arr[j + 1];
                arr[j + 1] = tmp;
                if (!first_step) printf(",");
                printf("{\"swap\":[%d,%d],\"array\":", j, j + 1);
                print_int_array(arr, n);
                printf("}");
                first_step = 0;
            }
        }
    }
    printf("],\"result\":");
    print_int_array(arr, n);
    printf("}\n");
}

/* ---------- 4. Binary Search with Steps ---------- */
void run_bsearch(int argc, char *argv[]) {
    int arr[MAX_ITEMS], n = 0;
    int target = (argc >= 4) ? atoi(argv[3]) : 0;
    if (argc >= 3) {
        char buf[1024];
        strncpy(buf, argv[2], sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        char *tok = strtok(buf, ",");
        while (tok && n < MAX_ITEMS) {
            arr[n++] = atoi(tok);
            tok = strtok(NULL, ",");
        }
    }

    int low = 0, high = n - 1, found = -1;
    printf("{\"steps\":[");
    int first_step = 1;
    while (low <= high) {
        int mid = low + (high - low) / 2;
        if (!first_step) printf(",");
        printf("{\"low\":%d,\"mid\":%d,\"high\":%d,\"mid_val\":%d}", low, mid, high, arr[mid]);
        first_step = 0;
        if (arr[mid] == target) {
            found = mid;
            break;
        } else if (arr[mid] < target) {
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    printf("],\"result\":{\"found\":%s,\"index\":%d,\"target\":%d}}\n",
           (found != -1) ? "true" : "false", found, target);
}

/* ---------- 5. BST Insert & Search ---------- */
typedef struct BSTNode {
    int val;
    struct BSTNode *left, *right;
} BSTNode;

BSTNode* bst_insert(BSTNode *root, int val, int *first_step) {
    if (!root) {
        BSTNode *node = (BSTNode *)malloc(sizeof(BSTNode));
        node->val = val;
        node->left = node->right = NULL;
        if (!*first_step) printf(",");
        printf("\"Inserted %d\"", val);
        *first_step = 0;
        return node;
    }
    if (val < root->val) root->left = bst_insert(root->left, val, first_step);
    else if (val > root->val) root->right = bst_insert(root->right, val, first_step);
    return root;
}

void bst_inorder(BSTNode *root, int *first) {
    if (!root) return;
    bst_inorder(root->left, first);
    if (!*first) printf(",");
    printf("%d", root->val);
    *first = 0;
    bst_inorder(root->right, first);
}

void bst_free(BSTNode *root) {
    if (!root) return;
    bst_free(root->left);
    bst_free(root->right);
    free(root);
}

void run_bst(int argc, char *argv[]) {
    /* Usage: hospital bst <csv_values> <search_target> */
    BSTNode *root = NULL;
    int first_step = 1;
    printf("{\"steps\":[");
    if (argc >= 3) {
        char buf[1024];
        strncpy(buf, argv[2], sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        char *tok = strtok(buf, ",");
        while (tok) {
            root = bst_insert(root, atoi(tok), &first_step);
            tok = strtok(NULL, ",");
        }
    }
    int target = (argc >= 4) ? atoi(argv[3]) : -1;
    int found = 0;
    BSTNode *curr = root;
    while (curr) {
        if (!first_step) printf(",");
        printf("\"Visited %d while searching for %d\"", curr->val, target);
        first_step = 0;
        if (curr->val == target) { found = 1; break; }
        curr = (target < curr->val) ? curr->left : curr->right;
    }
    printf("],\"result\":{\"found\":%s,\"inorder\":[", found ? "true" : "false");
    int first_in = 1;
    bst_inorder(root, &first_in);
    printf("]}}\n");
    bst_free(root);
}

/* ---------- 6. Graph Shortest Path (Dijkstra) ---------- */
void run_graph(int argc, char *argv[]) {
    /* 5 Hospital Departments: 0:Reception, 1:ER, 2:ICU, 3:Lab, 4:Pharmacy */
    int n = 5;
    int graph[5][5] = {
        {0, 2, 0, 4, 0},
        {2, 0, 3, 1, 0},
        {0, 3, 0, 2, 5},
        {4, 1, 2, 0, 2},
        {0, 0, 5, 2, 0}
    };
    const char *names[5] = {"Reception", "ER", "ICU", "Lab", "Pharmacy"};
    int src = (argc >= 3) ? atoi(argv[2]) : 0;
    int dst = (argc >= 4) ? atoi(argv[3]) : 4;
    if (src < 0 || src >= n) src = 0;
    if (dst < 0 || dst >= n) dst = 4;

    int dist[5], visited[5], parent[5];
    for (int i = 0; i < n; i++) { dist[i] = INF; visited[i] = 0; parent[i] = -1; }
    dist[src] = 0;

    printf("{\"steps\":[");
    int first_step = 1;
    for (int count = 0; count < n - 1; count++) {
        int u = -1;
        for (int i = 0; i < n; i++) {
            if (!visited[i] && (u == -1 || dist[i] < dist[u])) u = i;
        }
        if (u == -1 || dist[u] == INF) break;
        visited[u] = 1;
        if (!first_step) printf(",");
        printf("\"Visiting %s (dist=%d)\"", names[u], dist[u]);
        first_step = 0;

        for (int v = 0; v < n; v++) {
            if (!visited[v] && graph[u][v] && dist[u] + graph[u][v] < dist[v]) {
                dist[v] = dist[u] + graph[u][v];
                parent[v] = u;
                if (!first_step) printf(",");
                printf("\"Updated %s dist to %d via %s\"", names[v], dist[v], names[u]);
            }
        }
    }

    int path[5], plen = 0;
    for (int v = dst; v != -1; v = parent[v]) path[plen++] = v;

    printf("],\"result\":{\"distance\":%d,\"path\":[", dist[dst]);
    for (int i = plen - 1; i >= 0; i--) {
        printf("\"%s\"%s", names[path[i]], (i > 0) ? "," : "");
    }
    printf("]}}\n");
}

/* ---------- 7. Stack Undo ---------- */
void run_stack(int argc, char *argv[]) {
    /* Usage: hospital stack <csv_actions> <undo_count> */
    char stack[MAX_ITEMS][64];
    int top = -1;
    printf("{\"steps\":[");
    int first_step = 1;
    if (argc >= 3 && strlen(argv[2]) > 0) {
        char buf[1024];
        strncpy(buf, argv[2], sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        char *tok = strtok(buf, ",");
        while (tok && top < MAX_ITEMS - 1) {
            strncpy(stack[++top], tok, 63);
            stack[top][63] = '\0';
            if (!first_step) printf(",");
            printf("\"Pushed '%s' onto undo stack\"", stack[top]);
            first_step = 0;
            tok = strtok(NULL, ",");
        }
    }
    int undos = (argc >= 4) ? atoi(argv[3]) : 1;
    for (int i = 0; i < undos && top >= 0; i++) {
        if (!first_step) printf(",");
        printf("\"Undid (popped) '%s'\"", stack[top--]);
        first_step = 0;
    }
    printf("],\"result\":[");
    for (int i = 0; i <= top; i++) {
        printf("\"%s\"%s", stack[i], (i < top) ? "," : "");
    }
    printf("]}\n");
}

int main(int argc, char *argv[]) {
    if (argc < 2) {
        printf("{\"error\":\"No command provided\"}\n");
        return 1;
    }
    const char *cmd = argv[1];
    if (strcmp(cmd, "heap") == 0) run_heap(argc, argv);
    else if (strcmp(cmd, "queue") == 0) run_queue(argc, argv);
    else if (strcmp(cmd, "sort") == 0) run_sort(argc, argv);
    else if (strcmp(cmd, "bsearch") == 0) run_bsearch(argc, argv);
    else if (strcmp(cmd, "bst") == 0) run_bst(argc, argv);
    else if (strcmp(cmd, "graph") == 0) run_graph(argc, argv);
    else if (strcmp(cmd, "stack") == 0) run_stack(argc, argv);
    else {
        printf("{\"error\":\"Unknown command\"}\n");
        return 1;
    }
    return 0;
}
