"""
Tests for service classes
"""
import datetime
from unittest.mock import Mock, patch
from server.services import TaskManager, SyncManager, CompositeStateManager
from server.models import TaskModel, SyncModel


class TestTaskManager:
    """Test TaskManager class"""
    
    def test_init(self, mock_redis):
        manager = TaskManager(mock_redis)
        
        assert manager.redis == mock_redis
        assert manager.tasks_key == "tasks"
        assert manager.queue_key == "task_queue"
        assert manager.expire_time == 3600 * 24 * 7
    
    def test_calculate_score(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        # Test high priority
        task_high = TaskModel("ir_clouds", sample_timestamp, "high")
        score_high = manager._calculate_score(task_high)
        
        # Test normal priority
        task_normal = TaskModel("ir_clouds", sample_timestamp, "normal")
        score_normal = manager._calculate_score(task_normal)
        
        # Test low priority
        task_low = TaskModel("ir_clouds", sample_timestamp, "low")
        score_low = manager._calculate_score(task_low)
        
        # High priority should have lower score (higher priority)
        assert score_high < score_normal < score_low
    
    def test_create_task_new(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        # Mock no existing task for this slot
        mock_redis.hget.return_value = None
        
        task = manager.create_task("ir_clouds", sample_timestamp, "normal")
        
        assert task.composite == "ir_clouds"
        assert task.timestamp == sample_timestamp
        assert task.priority == "normal"
        assert task.status == "pending"
        
        # Verify the write went through the batched pipeline
        pipeline = mock_redis.pipeline.return_value
        pipeline.hset.assert_called_with("tasks", task.task_id, task.to_json())
        pipeline.zadd.assert_called()
        pipeline.execute.assert_called_once()
    
    def test_create_task_duplicate(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        existing_task = TaskModel("ir_clouds", sample_timestamp, "normal")
        existing_task.status = "pending"
        mock_redis.hget.return_value = existing_task.to_json()
        
        result = manager.create_task("ir_clouds", sample_timestamp, "high")
        
        assert result.task_id == existing_task.task_id
        assert result.status == "pending"
        # A duplicate is detected by one HGET, never a full table scan
        mock_redis.hgetall.assert_not_called()
        mock_redis.pipeline.return_value.execute.assert_not_called()
    
    def test_create_task_rebuilds_after_terminal_status(self, mock_redis, sample_timestamp):
        """A finished slot is not a duplicate: it can be rendered again"""
        manager = TaskManager(mock_redis)
        
        finished = TaskModel("ir_clouds", sample_timestamp, "normal")
        finished.status = "completed"
        mock_redis.hget.return_value = finished.to_json()
        
        result = manager.create_task("ir_clouds", sample_timestamp, "normal")
        
        assert result.status == "pending"
        mock_redis.pipeline.return_value.execute.assert_called_once()
    
    def test_create_task_dedups_running(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        running = TaskModel("ir_clouds", sample_timestamp, "normal")
        running.status = "running"
        mock_redis.hget.return_value = running.to_json()
        
        result = manager.create_task("ir_clouds", sample_timestamp, "normal")
        
        assert result.status == "running"
        mock_redis.pipeline.return_value.execute.assert_not_called()
    
    def test_get_task_exists(self, mock_redis, sample_task):
        manager = TaskManager(mock_redis)
        
        # Mock task exists in Redis
        mock_redis.hget.return_value = sample_task.to_json()
        
        result = manager.get_task(sample_task.task_id)
        
        assert result.task_id == sample_task.task_id
        assert result.composite == sample_task.composite
        mock_redis.hget.assert_called_with("tasks", sample_task.task_id)
    
    def test_get_task_not_exists(self, mock_redis):
        manager = TaskManager(mock_redis)
        
        # Mock task doesn't exist
        mock_redis.hget.return_value = None
        
        result = manager.get_task("nonexistent-task")
        
        assert result is None
    
    def test_peek_next_task(self, mock_redis, sample_task):
        manager = TaskManager(mock_redis)
        
        # Mock task in queue
        mock_redis.zrange.return_value = [sample_task.task_id]
        mock_redis.hget.return_value = sample_task.to_json()
        
        result = manager.peek_next_task()
        
        assert result.task_id == sample_task.task_id
        mock_redis.zrange.assert_called_with("task_queue", 0, -1)
    
    def test_peek_next_task_empty_queue(self, mock_redis):
        manager = TaskManager(mock_redis)
        
        # Mock empty queue
        mock_redis.zrange.return_value = []
        
        result = manager.peek_next_task()
        
        assert result is None
    
    def test_claim_task_success(self, mock_redis, sample_task):
        manager = TaskManager(mock_redis)
        
        # Mock task exists in queue and Redis
        mock_redis.zscore.return_value = 1000  # Task exists in queue
        mock_redis.hget.return_value = sample_task.to_json()
        
        result = manager.claim_task(sample_task.task_id, "worker-123")
        
        assert result.task_id == sample_task.task_id
        assert result.status == "running"
        assert result.worker_id == "worker-123"
        assert result.started is not None
        
        # Verify Redis operations
        mock_redis.zrem.assert_called_with("task_queue", sample_task.task_id)
        mock_redis.hset.assert_called()
    
    def test_claim_task_not_in_queue(self, mock_redis):
        manager = TaskManager(mock_redis)
        
        # Mock task not in queue
        mock_redis.zscore.return_value = None
        
        result = manager.claim_task("nonexistent-task", "worker-123")
        
        assert result is None
    
    def test_update_task_status_success(self, mock_redis, sample_task):
        manager = TaskManager(mock_redis)
        
        # Mock task exists
        mock_redis.hget.return_value = sample_task.to_json()
        
        result = manager.update_task_status(sample_task.task_id, "completed", "Success")
        
        assert result is True
        mock_redis.hset.assert_called()
        mock_redis.expire.assert_called()
    
    def test_update_task_status_not_found(self, mock_redis):
        manager = TaskManager(mock_redis)
        
        # Mock task doesn't exist
        mock_redis.hget.return_value = None
        
        result = manager.update_task_status("nonexistent-task", "completed")
        
        assert result is False
    
    def test_get_tasks_no_filter(self, mock_redis, sample_task):
        manager = TaskManager(mock_redis)
        
        # Mock tasks in Redis
        mock_redis.hgetall.return_value = {
            sample_task.task_id: sample_task.to_json()
        }
        
        tasks, total = manager.get_tasks()
        
        assert len(tasks) == 1
        assert total == 1
        assert tasks[0].task_id == sample_task.task_id
    
    def test_get_tasks_with_filters(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        # Create multiple tasks
        task1 = TaskModel("ir_clouds", sample_timestamp, "normal")
        task1.status = "pending"
        
        task2 = TaskModel("true_color", sample_timestamp, "high")
        task2.status = "completed"
        
        # Mock tasks in Redis
        mock_redis.hgetall.return_value = {
            task1.task_id: task1.to_json(),
            task2.task_id: task2.to_json()
        }
        
        # Filter by status
        tasks, total = manager.get_tasks(status="pending")
        assert len(tasks) == 1
        assert tasks[0].status == "pending"
        
        # Filter by composite
        tasks, total = manager.get_tasks(composite="true_color")
        assert len(tasks) == 1
        assert tasks[0].composite == "true_color"
    
    def test_promote_tasks_in_queue(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        # Create tasks for promotion testing - use exact same timestamp for promotion
        promote_task = TaskModel("ir_clouds", sample_timestamp, "normal")
        other_task = TaskModel("true_color", sample_timestamp.replace(hour=13), "normal")
        
        # Mock queue with task IDs
        mock_redis.zrange.return_value = [promote_task.task_id, other_task.task_id]
        
        # Mock task retrieval - promote_task should be promoted, other_task should not
        def mock_hget(key, task_id):
            if task_id == promote_task.task_id:
                return promote_task.to_json()
            elif task_id == other_task.task_id:
                return other_task.to_json()
            return None
        
        mock_redis.hget.side_effect = mock_hget
        
        # Call promote tasks with same timestamp as promote_task
        manager.promote_tasks(sample_timestamp)
        
        # Verify that tasks were updated (hset called for promoted task)
        assert mock_redis.hset.call_count >= 1
        assert mock_redis.zadd.call_count >= 1
    
    def test_peek_next_task_deleted_task(self, mock_redis):
        manager = TaskManager(mock_redis)
        
        # Mock task ID in queue but task doesn't exist in hash
        mock_redis.zrange.return_value = ["deleted-task-id"]
        mock_redis.hget.return_value = None  # Task was deleted
        
        result = manager.peek_next_task()
        
        assert result is None
        # Verify task was removed from queue
        mock_redis.zrem.assert_called_with("task_queue", "deleted-task-id")
    
    def test_peek_next_task_with_priority_filter(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        # Create tasks with different priorities
        high_task = TaskModel("ir_clouds", sample_timestamp, "high")
        normal_task = TaskModel("true_color", sample_timestamp, "normal")
        
        # Mock queue with both tasks
        mock_redis.zrange.return_value = [high_task.task_id, normal_task.task_id]
        
        # Mock task retrieval
        def mock_hget(key, task_id):
            if task_id == high_task.task_id:
                return high_task.to_json()
            elif task_id == normal_task.task_id:
                return normal_task.to_json()
            return None
        
        mock_redis.hget.side_effect = mock_hget
        
        # Filter by high priority only
        result = manager.peek_next_task(priorities=["high"])
        
        assert result.task_id == high_task.task_id
        assert result.priority == "high"
    
    def test_peek_next_task_with_composite_filter(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        # Create tasks with different composites
        ir_task = TaskModel("ir_clouds", sample_timestamp, "normal")
        tc_task = TaskModel("true_color", sample_timestamp, "normal")
        
        # Mock queue with both tasks
        mock_redis.zrange.return_value = [ir_task.task_id, tc_task.task_id]
        
        # Mock task retrieval
        def mock_hget(key, task_id):
            if task_id == ir_task.task_id:
                return ir_task.to_json()
            elif task_id == tc_task.task_id:
                return tc_task.to_json()
            return None
        
        mock_redis.hget.side_effect = mock_hget
        
        # Filter by true_color composite only
        result = manager.peek_next_task(composites=["true_color"])
        
        assert result.task_id == tc_task.task_id
        assert result.composite == "true_color"
    
    def test_peek_next_task_no_matching_filters(self, mock_redis, sample_timestamp):
        manager = TaskManager(mock_redis)
        
        # Create task with normal priority
        normal_task = TaskModel("ir_clouds", sample_timestamp, "normal")
        
        # Mock queue with task
        mock_redis.zrange.return_value = [normal_task.task_id]
        mock_redis.hget.return_value = normal_task.to_json()
        
        # Filter by high priority only (should not match)
        result = manager.peek_next_task(priorities=["high"])
        
        assert result is None
    
    def test_claim_task_deleted_task(self, mock_redis):
        manager = TaskManager(mock_redis)
        
        # Mock task exists in queue but not in hash
        mock_redis.zscore.return_value = 1000  # Task exists in queue
        mock_redis.hget.return_value = None  # But task was deleted from hash
        
        result = manager.claim_task("deleted-task-id", "worker-123")
        
        assert result is None
        # Verify task was removed from queue
        mock_redis.zrem.assert_called_with("task_queue", "deleted-task-id")


class TestSyncManager:
    """Test SyncManager class"""
    
    def test_init(self, mock_redis):
        manager = SyncManager(mock_redis)
        
        assert manager.redis == mock_redis
        assert manager.syncs_key == "syncs"
        assert manager.timestamps_key == "syncs_timestamps"
        assert manager.expire_time == 3600 * 24 * 30
    
    def test_get_timestamp_key(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        
        result = manager._get_timestamp_key("himawari", sample_timestamp)
        
        assert result == "himawari:20250115_1200"
    
    def test_create_sync_new(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        
        # Mock sync doesn't exist
        mock_redis.hexists.return_value = False
        
        manager.create_sync("himawari", sample_timestamp)
        
        # Verify Redis calls
        mock_redis.hset.assert_called()
        mock_redis.zadd.assert_called()
        mock_redis.expire.assert_called()
    
    def test_create_sync_exists(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        
        # Mock sync already exists
        mock_redis.hexists.return_value = True
        
        manager.create_sync("himawari", sample_timestamp)
        
        # Should not create new sync
        mock_redis.hset.assert_not_called()
    
    def test_update_progress_existing(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        
        # Create existing sync
        existing_sync = SyncModel("himawari", sample_timestamp)
        existing_sync.status = 'pending'
        
        # Mock existing sync in Redis
        mock_redis.hget.return_value = existing_sync.to_json()
        
        manager.update_progress("himawari", sample_timestamp, status="running", files=5, size=1024)
        
        # Verify Redis calls
        mock_redis.hset.assert_called()
        mock_redis.zadd.assert_called()
        mock_redis.expire.assert_called()
    
    def test_update_progress_new(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        
        # Mock no existing sync
        mock_redis.hget.return_value = None
        
        manager.update_progress("himawari", sample_timestamp, status="running")
        
        # Should create new sync and update it
        mock_redis.hset.assert_called()
        mock_redis.zadd.assert_called()
    
    def test_get_sync_exists(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        
        # Create sample sync
        sync = SyncModel("himawari", sample_timestamp)
        sync.status = "completed"
        sync.files = 10
        
        # Mock sync exists in Redis
        mock_redis.hget.return_value = sync.to_json()
        
        result = manager.get_sync("himawari", sample_timestamp)
        
        assert result["status"] == "completed"
        assert result["files"] == 10
        assert result["timestamp"] == sample_timestamp
        assert result["source"] == "himawari"
    
    def test_get_sync_not_exists(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        
        # Mock sync doesn't exist
        mock_redis.hget.return_value = None
        
        result = manager.get_sync("himawari", sample_timestamp)
        
        assert result is None
    
    def test_get_syncs_with_pagination(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        
        # Mock timestamp keys
        mock_redis.zrevrange.return_value = ["himawari:20250115_1200", "himawari:20250115_1000"]
        
        # Create sample syncs
        sync1 = SyncModel("himawari", sample_timestamp)
        sync2 = SyncModel("himawari", sample_timestamp.replace(hour=10))
        
        # Mock sync data
        mock_redis.hget.side_effect = [sync1.to_json(), sync2.to_json()]
        
        results, total = manager.get_syncs(source="himawari", limit=2, offset=0)
        
        assert total == 2
        assert len(results) == 2
        assert results[0]["timestamp"] == sample_timestamp
        
        # Verify Redis calls
        mock_redis.zrevrange.assert_called_with("syncs_timestamps", 0, -1)
    
    def test_get_syncs_filters_by_status(self, mock_redis, sample_timestamp):
        manager = SyncManager(mock_redis)
        mock_redis.zrevrange.return_value = [
            "himawari:20250115_1200",
            "himawari:20250115_1000",
            "goes:20250115_0800",
        ]

        completed = SyncModel("himawari", sample_timestamp)
        completed.status = "completed"
        running = SyncModel("himawari", sample_timestamp.replace(hour=10))
        running.status = "running"
        other_source = SyncModel("goes", sample_timestamp.replace(hour=8))
        other_source.status = "completed"
        mock_redis.hget.side_effect = [
            completed.to_json(),
            running.to_json(),
            other_source.to_json(),
        ]

        results, total = manager.get_syncs(
            source="himawari", limit=10, offset=0, status="completed"
        )

        assert total == 1
        assert len(results) == 1
        assert results[0]["timestamp"] == sample_timestamp
        assert results[0]["status"] == "completed"
    
    def test_update_progress_with_task_manager_promotion(self, mock_redis, sample_timestamp):
        # Create mock task manager
        mock_task_manager = Mock()
        manager = SyncManager(mock_redis, mock_task_manager)
        
        # Create existing sync with pending status
        existing_sync = SyncModel("himawari", sample_timestamp)
        existing_sync.status = "pending"
        
        # Mock existing sync in Redis
        mock_redis.hget.return_value = existing_sync.to_json()
        
        # Update status to completed (should trigger task promotion)
        manager.update_progress("himawari", sample_timestamp, status="completed")
        
        # Verify task manager promotion was called
        mock_task_manager.promote_tasks.assert_called_once_with(sample_timestamp)
        
        # Verify Redis operations
        mock_redis.hset.assert_called()
        mock_redis.zadd.assert_called()
    
    def test_update_progress_no_task_manager(self, mock_redis, sample_timestamp):
        # Create manager without task manager
        manager = SyncManager(mock_redis, task_manager=None)
        
        # Create existing sync
        existing_sync = SyncModel("himawari", sample_timestamp)
        existing_sync.status = 'pending'
        
        # Mock existing sync in Redis
        mock_redis.hget.return_value = existing_sync.to_json()
        
        # Update status to completed (should not crash without task manager)
        manager.update_progress("himawari", sample_timestamp, status="completed")
        
        # Verify Redis operations still work
        mock_redis.hset.assert_called()
        mock_redis.zadd.assert_called()


class TestCompositeStateManager:
    """Test CompositeStateManager functionality"""
    
    def setup_method(self):
        """Setup test fixtures"""
        self.mock_redis = Mock()
        self.mock_redis.hkeys.return_value = []  # Default: no stale keys in Redis
        self.test_timestamp = datetime.datetime(2025, 1, 15, 12, 0, 0, tzinfo=datetime.timezone.utc)
        self.test_timestamp_str = self.test_timestamp.isoformat()
        
        # Mock composite states for initialization
        self.composite_states = {
            "ir_clouds": self.test_timestamp,
            "true_color": None,
            "ash": self.test_timestamp
        }
    
    def test_init_with_composite_states(self):
        """Test CompositeStateManager initialization with composite states"""
        # Mock get method to return None (no existing data)
        with patch.object(CompositeStateManager, "get", return_value=None):
            with patch.object(CompositeStateManager, "update") as mock_update:
                manager = CompositeStateManager(self.mock_redis, self.composite_states)
                
                assert manager.redis_client == self.mock_redis
                assert manager.key == "composite_state"
                
                # Should call update for each composite with non-None timestamp
                expected_calls = [
                    (("ir_clouds", self.test_timestamp), {}),
                    (("true_color", None), {}),
                    (("ash", self.test_timestamp), {})
                ]
                assert mock_update.call_count == 3
    
    def test_init_with_existing_redis_data(self):
        """Test initialization when Redis already has data"""
        existing_timestamp = datetime.datetime(2025, 1, 15, 10, 0, 0, tzinfo=datetime.timezone.utc)
        
        def mock_get_side_effect(composite):
            if composite == "ir_clouds":
                return existing_timestamp  # Different from composite_states
            return None
        
        with patch.object(CompositeStateManager, "get", side_effect=mock_get_side_effect):
            with patch.object(CompositeStateManager, "update") as mock_update:
                manager = CompositeStateManager(self.mock_redis, self.composite_states)
                
                # Should update ir_clouds because timestamps are different
                # Should update true_color and ash because Redis has None
                assert mock_update.call_count == 3
    
    def test_init_cleans_stale_composites(self):
        """Test that stale composites are removed from Redis when available_composites changes"""
        # Simulate: Redis has 'ir_clouds', 'old_composite', 'true_color'
        # But current composite_states only has 'ir_clouds', 'true_color', 'ash'
        self.mock_redis.hkeys.return_value = [b"ir_clouds", b"old_composite", b"true_color"]

        with patch.object(CompositeStateManager, "update"):
            CompositeStateManager(self.mock_redis, self.composite_states)

            # hdel should be called with the one stale key: 'old_composite'
            self.mock_redis.hdel.assert_called_once_with("composite_state", b"old_composite")

    def test_init_no_stale_composites(self):
        """Test that no hdel is called when there are no stale composites"""
        # Redis keys match current composite_states exactly
        self.mock_redis.hkeys.return_value = [b"ir_clouds", b"true_color", b"ash"]

        with patch.object(CompositeStateManager, "update"):
            CompositeStateManager(self.mock_redis, self.composite_states)

            # hdel should NOT be called — no stale keys
            self.mock_redis.hdel.assert_not_called()

    def test_get_specific_composite_exists(self):
        """Test getting a specific composite that exists"""
        mock_states = {
            "ir_clouds": self.test_timestamp_str,
            "true_color": self.test_timestamp_str
        }
        self.mock_redis.hgetall.return_value = mock_states
        
        manager = CompositeStateManager(self.mock_redis, {})
        result = manager.get("ir_clouds")
        
        assert result == self.test_timestamp
        self.mock_redis.hgetall.assert_called_with("composite_state")
    
    def test_get_specific_composite_not_exists(self):
        """Test getting a specific composite that doesn't exist"""
        self.mock_redis.hgetall.return_value = {}
        
        manager = CompositeStateManager(self.mock_redis, {})
        result = manager.get("ir_clouds")
        
        assert result is None
        self.mock_redis.hgetall.assert_called_with("composite_state")
    
    def test_get_specific_composite_invalid_timestamp(self):
        """Test getting a specific composite with invalid timestamp format"""
        mock_states = {
            "ir_clouds": "invalid_timestamp"
        }
        self.mock_redis.hgetall.return_value = mock_states
        
        manager = CompositeStateManager(self.mock_redis, {})
        result = manager.get("ir_clouds")
        
        assert result is None
        self.mock_redis.hgetall.assert_called_with("composite_state")
    
    def test_get_all_composites(self):
        """Test getting all composites"""
        mock_states = {
            "ir_clouds": self.test_timestamp_str,
            "true_color": self.test_timestamp_str,
            "ash": None,
            "night_microphysics": "invalid_timestamp"
        }
        self.mock_redis.hgetall.return_value = mock_states
        
        manager = CompositeStateManager(self.mock_redis, {})
        result = manager.get()
        
        expected = {
            "ir_clouds": self.test_timestamp,
            "true_color": self.test_timestamp,
            "ash": None,
            "night_microphysics": None
        }
        assert result == expected
        self.mock_redis.hgetall.assert_called_with("composite_state")
    
    def test_get_all_composites_empty(self):
        """Test getting all composites when none exist"""
        self.mock_redis.hgetall.return_value = {}
        
        manager = CompositeStateManager(self.mock_redis, {})
        result = manager.get()
        
        assert result == {}
        self.mock_redis.hgetall.assert_called_with("composite_state")
    
    def test_update_composite(self):
        """Test updating a composite"""
        manager = CompositeStateManager(self.mock_redis, {})
        
        # Mock the lock context manager
        mock_lock = Mock()
        manager.lock = mock_lock
        mock_lock.__enter__ = Mock(return_value=mock_lock)
        mock_lock.__exit__ = Mock(return_value=None)
        
        manager.update("ir_clouds", self.test_timestamp)
        
        self.mock_redis.hset.assert_called_once_with("composite_state", "ir_clouds", self.test_timestamp_str)
        mock_lock.__enter__.assert_called_once()
        mock_lock.__exit__.assert_called_once()
    
    def test_update_with_none_timestamp(self):
        """Test updating a composite with None timestamp"""
        manager = CompositeStateManager(self.mock_redis, {})
        
        # Mock the lock context manager
        mock_lock = Mock()
        manager.lock = mock_lock
        mock_lock.__enter__ = Mock(return_value=mock_lock)
        mock_lock.__exit__ = Mock(return_value=None)
        
        manager.update("ir_clouds", None)
        
        self.mock_redis.hset.assert_called_once_with("composite_state", "ir_clouds", "")
        mock_lock.__enter__.assert_called_once()
        mock_lock.__exit__.assert_called_once()
